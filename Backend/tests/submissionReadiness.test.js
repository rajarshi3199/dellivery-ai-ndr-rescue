import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import pino from 'pino';

import { Conversation } from '../src/models/Conversation.js';
import { Shipment } from '../src/models/Shipment.js';
import { ShipmentEvent } from '../src/models/ShipmentEvent.js';
import { TMSAction } from '../src/models/TMSAction.js';
import { BrandConfig } from '../src/models/BrandConfig.js';
import { VoiceCall } from '../src/models/VoiceCall.js';
import { computeMedian } from '../src/controllers/metricsController.js';
import { loadKnownCustomerPii } from '../src/controllers/conversationController.js';
import { postEvalConversationMessage } from '../src/controllers/evalController.js';
import { setEvalTmsApiKey, clearEvalTmsApiKey } from '../src/services/evalKeyStore.js';
import { defaultShipmentService } from '../src/services/shipmentService.js';
import { defaultNdrAgent } from '../src/agents/ndrAgent.js';
import { redactTextForLlm } from '../src/utils/conversationPii.js';
import { env } from '../src/config/env.js';
import app from '../src/app.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_sub_ready_test';

function makeMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('Final Submission Readiness: Eval Key Fail-Closed, PII, Median, Reconcile & EVALUATOR_API_KEY', () => {
  let server;
  let baseUrl;
  let prevOpKey;
  let prevEvalKey;
  let prevNodeEnv;

  before(async () => {
    prevOpKey = env.OPERATOR_API_KEY;
    prevEvalKey = env.EVALUATOR_API_KEY;
    prevNodeEnv = env.NODE_ENV;
    env.OPERATOR_API_KEY = 'sr-operator-secret';
    env.EVALUATOR_API_KEY = 'sr-evaluator-readonly';
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    env.OPERATOR_API_KEY = prevOpKey;
    env.EVALUATOR_API_KEY = prevEvalKey;
    env.NODE_ENV = prevNodeEnv;
    server.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      Conversation.deleteMany({}),
      Shipment.deleteMany({}),
      ShipmentEvent.deleteMany({}),
      TMSAction.deleteMany({}),
      BrandConfig.deleteMany({}),
      VoiceCall.deleteMany({}),
    ]);
  });

  const opHeaders = (role = 'operator') => ({
    Authorization: 'Bearer sr-operator-secret',
    'x-operator-role': role,
    'x-operator-id': `test-${role}`,
    'Content-Type': 'application/json',
  });

  const evalHeaders = (spoofedRole = 'admin') => ({
    Authorization: 'Bearer sr-evaluator-readonly',
    'x-operator-role': spoofedRole,
    'x-operator-id': 'eval-reviewer',
    'Content-Type': 'application/json',
  });

  it('Task 1: fails closed with HTTP 409 EVAL_KEY_EXPIRED when evaluator key is missing or expired (never falls back to TMS_API_KEY)', async () => {
    const conv = await Conversation.create({ awb: 'EVAL-MISS-1', language: 'en', status: 'active', isEval: true });
    clearEvalTmsApiKey(conv._id);

    const prevProcessTmsKey = process.env.TMS_API_KEY;
    process.env.TMS_API_KEY = 'platform-key-must-never-be-used';
    try {
      // Missing key -> 409 EVAL_KEY_EXPIRED
      const resMissing = makeMockRes();
      await postEvalConversationMessage(
        { params: { id: String(conv._id) }, body: { text: 'Deliver tomorrow morning' } },
        resMissing,
        (e) => { throw e; }
      );
      assert.equal(resMissing.statusCode, 409);
      assert.equal(resMissing.body.code, 'EVAL_KEY_EXPIRED');

      // Expired key -> 409 EVAL_KEY_EXPIRED
      setEvalTmsApiKey(conv._id, 'scoped-eval-key', -10);
      const resExpired = makeMockRes();
      await postEvalConversationMessage(
        { params: { id: String(conv._id) }, body: { text: 'Deliver tomorrow morning' } },
        resExpired,
        (e) => { throw e; }
      );
      assert.equal(resExpired.statusCode, 409);
      assert.equal(resExpired.body.code, 'EVAL_KEY_EXPIRED');

      // Valid key -> proceeds without returning EVAL_KEY_EXPIRED
      setEvalTmsApiKey(conv._id, 'scoped-eval-key', 60_000);
      const origProcess = defaultNdrAgent.processCustomerMessage;
      let capturedKeyRef = false;
      defaultNdrAgent.processCustomerMessage = async ({ knownPii }) => {
        capturedKeyRef = Boolean(knownPii);
        return { status: 'active', language: 'en', intent: 'reattempt', reply: 'ok', suppressed: false, outcome: {} };
      };
      try {
        const resValid = makeMockRes();
        await postEvalConversationMessage(
          { params: { id: String(conv._id) }, body: { text: 'Deliver tomorrow morning' } },
          resValid,
          (e) => { throw e; }
        );
        assert.equal(resValid.statusCode, 200);
        assert.equal(capturedKeyRef, true);
      } finally {
        defaultNdrAgent.processCustomerMessage = origProcess;
        clearEvalTmsApiKey(conv._id);
      }
    } finally {
      if (prevProcessTmsKey === undefined) delete process.env.TMS_API_KEY;
      else process.env.TMS_API_KEY = prevProcessTmsKey;
    }
  });

  it('Task 3: loads known customer PII and redacts customer name, phone, and email on follow-up turns', async () => {
    await Shipment.create({
      awb: 'PII-FU-1',
      ndrStatus: 'open',
      rawSnapshot: {
        customer: { name: 'Raghavendra Kulkarni', phone: '9876543210', email: 'raghav@example.com' },
      },
    });

    const knownPii = await loadKnownCustomerPii('PII-FU-1');
    assert.equal(knownPii.name, 'Raghavendra Kulkarni');
    assert.equal(knownPii.phone, '9876543210');
    assert.equal(knownPii.email, 'raghav@example.com');

    const redacted = redactTextForLlm(
      'Hi, this is Raghavendra Kulkarni. Call 9876543210 or mail raghav@example.com tomorrow.',
      knownPii
    );
    assert.equal(redacted.includes('Raghavendra Kulkarni'), false);
    assert.equal(redacted.includes('9876543210'), false);
    assert.equal(redacted.includes('raghav@example.com'), false);

    // Also verifies eval follow-up passes knownPii derived from Shipment snapshot into agent
    const conv = await Conversation.create({ awb: 'PII-FU-1', language: 'en', status: 'active', isEval: true });
    setEvalTmsApiKey(conv._id, 'scoped-eval-key', 60_000);
    const origProcess = defaultNdrAgent.processCustomerMessage;
    let passedPii = null;
    defaultNdrAgent.processCustomerMessage = async ({ knownPii: kp }) => {
      passedPii = kp;
      return { status: 'active', language: 'en', intent: 'clarify', reply: 'ok', suppressed: false, outcome: {} };
    };
    try {
      const res = makeMockRes();
      await postEvalConversationMessage(
        { params: { id: String(conv._id) }, body: { text: 'I am Raghavendra Kulkarni, deliver tomorrow.' } },
        res,
        (e) => { throw e; }
      );
      assert.equal(res.statusCode, 200);
      assert.equal(passedPii.name, 'Raghavendra Kulkarni');
      assert.equal(passedPii.phone, '9876543210');
    } finally {
      defaultNdrAgent.processCustomerMessage = origProcess;
      clearEvalTmsApiKey(conv._id);
    }
  });

  it('Task 4: computes medianResolutionTimeMinutes accurately (empty, odd, even) and returns INR cost estimates', async () => {
    assert.equal(computeMedian([]), null);
    assert.equal(computeMedian([10, 90, 30]), 30);
    assert.equal(computeMedian([10, 20, 40, 90]), 30);

    // Empty dataset -> null
    const emptyOv = await (await fetch(`${baseUrl}/api/metrics/overview`, { headers: opHeaders('viewer') })).json();
    assert.equal(emptyOv.metrics.medianResolutionTimeMinutes, null);
    assert.equal(emptyOv.metrics.avgResolutionTimeMinutes, null);

    // Skewed resolved durations: 10m, 20m, 180m -> avg = 70.0, median = 20.0
    const base = new Date('2026-12-24T05:00:00Z');
    await Conversation.insertMany([
      { awb: 'MED-1', status: 'resolved', createdAt: base, outcome: { completedAt: new Date(base.getTime() + 10 * 60_000) } },
      { awb: 'MED-2', status: 'resolved', createdAt: base, outcome: { completedAt: new Date(base.getTime() + 20 * 60_000) } },
      { awb: 'MED-3', status: 'resolved', createdAt: base, outcome: { completedAt: new Date(base.getTime() + 180 * 60_000) } },
    ]);
    const ov = await (await fetch(`${baseUrl}/api/metrics/overview`, { headers: opHeaders('viewer') })).json();
    assert.equal(ov.metrics.avgResolutionTimeMinutes, 70);
    assert.equal(ov.metrics.medianResolutionTimeMinutes, 20);

    // Evaluation summary includes USD + approx INR estimate
    const es = await (await fetch(`${baseUrl}/api/metrics/evaluation-summary`, { headers: evalHeaders() })).json();
    assert.equal(typeof es.summary.usageAndCost.approxUsdToInrRate, 'number');
    assert.equal(typeof es.summary.usageAndCost.estimatedCostInr, 'number');
    assert.equal(typeof es.summary.usageAndCost.estimatedCostPerRescuedInr, 'number');
    assert.ok(es.summary.usageAndCost.estimatedCostPerRescuedInr < 10);
  });

  it('Task 5: reconciles ambiguous TMS actions in open-access mode and prevents duplicates/invalid IDs', async () => {
    const act = await TMSAction.create({
      awb: 'REC-AWB-1',
      actionType: 'reattempt',
      logicalKey: 'lk-rec-1',
      idempotencyKey: 'ik-rec-1',
      status: 'ambiguous',
      attemptCount: 1,
    });
    await Shipment.create({ awb: 'REC-AWB-1', status: 'NDR', activeReattemptActionId: String(act._id) });

    // Invalid ObjectId -> 400
    assert.equal(
      (await fetch(`${baseUrl}/api/tms/actions/not-an-id/reconcile`, {
        method: 'POST',
      })).status,
      400
    );
    // Missing ID -> 404
    assert.equal(
      (await fetch(`${baseUrl}/api/tms/actions/${new mongoose.Types.ObjectId()}/reconcile`, {
        method: 'POST',
        headers: opHeaders('operator'),
      })).status,
      404
    );

    // Mock read-only TMS client lookup (no writes!)
    const origReconcile = defaultShipmentService.actionService.reconcileAmbiguousAction;
    let calls = 0;
    defaultShipmentService.actionService.reconcileAmbiguousAction = async (id, opts) => {
      calls += 1;
      const updated = await TMSAction.findByIdAndUpdate(
        id,
        { $set: { status: opts.markAs || 'ambiguous', 'reconciliation.notes': opts.notes } },
        { returnDocument: 'after' }
      ).lean();
      await Shipment.updateOne({ awb: 'REC-AWB-1' }, { $set: { activeReattemptActionId: null } });
      return { action: updated, timelineCount: 1 };
    };
    try {
      const ok = await fetch(`${baseUrl}/api/tms/actions/${act._id}/reconcile`, {
        method: 'POST',
        headers: opHeaders('operator'),
        body: JSON.stringify({ markAs: 'reconciled', notes: 'Verified on TMS timeline' }),
      });
      assert.equal(ok.status, 200);
      assert.equal(calls, 1);
      assert.equal((await ok.json()).data.action.status, 'reconciled');
      assert.equal((await Shipment.findOne({ awb: 'REC-AWB-1' }).lean()).activeReattemptActionId, null);

      // Duplicate reconciliation -> 409 ACTION_NOT_AMBIGUOUS
      const dup = await fetch(`${baseUrl}/api/tms/actions/${act._id}/reconcile`, {
        method: 'POST',
        headers: opHeaders('admin'),
        body: JSON.stringify({ markAs: 'reconciled' }),
      });
      assert.equal(dup.status, 409);
      assert.equal((await dup.json()).code, 'ACTION_NOT_AMBIGUOUS');
      assert.equal(calls, 1);
    } finally {
      defaultShipmentService.actionService.reconcileAmbiguousAction = origReconcile;
    }

    // Evaluator CAN read /api/tms/actions
    const listRes = await fetch(`${baseUrl}/api/tms/actions?awb=REC-AWB-1`, { headers: evalHeaders('admin') });
    assert.equal(listRes.status, 200);
    assert.equal((await listRes.json()).data.length, 1);
  });

  it('Task 6: serves all 7 tabs and write endpoints directly without API-key login (open-access mode)', async () => {
    const conv = await Conversation.create({
      awb: 'EVAL-RO-1',
      language: 'en',
      status: 'active',
      messages: [{ role: 'customer', text: 'Call me at 9876543210', maskedText: 'Call me at [PHONE]' }],
    });

    const sess = await (await fetch(`${baseUrl}/api/auth/session`)).json();
    assert.equal(sess.session.role, 'operator');
    assert.equal(sess.session.isEvaluator, false);
    assert.equal(sess.session.readOnly, false);
    assert.equal(sess.session.authenticated, true);

    // All 7 tabs' read endpoints return 200 without API key
    for (const ep of [
      '/api/metrics/overview',
      '/api/shipments',
      '/api/conversations',
      `/api/conversations/${conv._id}`,
      '/api/voice-calls/stats',
      '/api/voice-calls',
      '/api/voice-calls/called-conversations',
      '/api/brands',
      '/api/metrics/evaluation-summary',
      '/api/tms/sync/status',
      '/api/tms/actions',
    ]) {
      const r = await fetch(`${baseUrl}${ep}`);
      assert.equal(r.status, 200, `Open-access GET ${ep} expected 200, got ${r.status}`);
    }

    // Stored maskedText remains intact
    const convDetail = await (await fetch(`${baseUrl}/api/conversations/${conv._id}`)).json();
    assert.equal(convDetail.data.messages[0].maskedText, 'Call me at [PHONE]');

    // Timeline endpoint works directly without auth
    await ShipmentEvent.create({
      dedupeKey: 'sec-ev-1',
      awb: 'EVAL-RO-1',
      source: 'tms_ndr_poll',
      actor: 'tms',
      eventType: 'ndr_event_received',
      rawPayload: { awb: 'EVAL-RO-1', customer: { name: 'Secret Customer', phone: '9876543210' } },
    });
    const tlRes = await fetch(`${baseUrl}/api/shipments/EVAL-RO-1/timeline`);
    assert.equal(tlRes.status, 200);

    // Brand write works directly without auth
    const brandRes = await fetch(`${baseUrl}/api/brands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brandName: 'Open Access Brand' }),
    });
    assert.equal(brandRes.status, 201);

    // Production without keys still serves open access cleanly (no 503)
    const savedOp = env.OPERATOR_API_KEY;
    const savedEval = env.EVALUATOR_API_KEY;
    const savedEnv = env.NODE_ENV;
    try {
      env.OPERATOR_API_KEY = '';
      env.EVALUATOR_API_KEY = '';
      env.NODE_ENV = 'production';
      assert.equal((await fetch(`${baseUrl}/api/metrics/overview`)).status, 200);
    } finally {
      env.OPERATOR_API_KEY = savedOp;
      env.EVALUATOR_API_KEY = savedEval;
      env.NODE_ENV = savedEnv;
    }
  });
});
