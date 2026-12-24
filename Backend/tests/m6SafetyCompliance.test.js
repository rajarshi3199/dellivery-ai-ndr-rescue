import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import pino from 'pino';

import { Shipment } from '../src/models/Shipment.js';
import { Conversation } from '../src/models/Conversation.js';
import { ShipmentEvent } from '../src/models/ShipmentEvent.js';
import { NdrConversationAgent } from '../src/agents/ndrAgent.js';
import {
  containsInventedPaymentLink,
  getSafeNoPromiseReply,
  isStopMessage,
  violatesNoPromisePolicy,
} from '../src/agents/policyGuardrails.js';
import {
  redactSecrets,
  redactTextForLlm,
  sanitizeErrorMessage,
} from '../src/utils/conversationPii.js';
import { maskPii } from '../src/utils/piiMask.js';
import { env } from '../src/config/env.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { startConversationWithService } from '../src/controllers/conversationController.js';
import app from '../src/app.js';

const silentLogger = pino({ level: 'silent' });
const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_m6_test';

function makeStubLlm(responses) {
  let idx = 0;
  const prompts = [];
  return {
    prompts,
    async generateJson({ contents }) {
      prompts.push(contents[0]?.parts?.[0]?.text || '');
      const data = responses[idx] ?? responses[responses.length - 1];
      idx += 1;
      return { data, usage: { promptTokens: 25, outputTokens: 12 }, model: 'stub-m6' };
    },
  };
}

describe('M6 Unit: PII, Secrets, STOP Variations & No-Promise Guardrails', () => {
  it('masks phone, email, customer name, and secret tokens before Gemini prompts & errors', () => {
    const sample =
      'Name Aarav Mehta, call +91 9876543210, mail aarav@example.com, token tms_abcdef1234567890abcd, key AIzaSyD1234567890123456789012345';
    const masked = redactTextForLlm(sample, {
      name: 'Aarav Mehta',
      phone: '9876543210',
      email: 'aarav@example.com',
    });
    assert.doesNotMatch(masked, /Aarav Mehta/);
    assert.doesNotMatch(masked, /9876543210/);
    assert.doesNotMatch(masked, /aarav@example\.com/);
    assert.doesNotMatch(masked, /tms_abcdef1234567890abcd/);
    assert.doesNotMatch(masked, /AIzaSyD1234567890123456789012345/);

    const errSafe = sanitizeErrorMessage('Failed for +919123456789 bearer Bearer secretToken123456789');
    assert.doesNotMatch(errSafe, /9123456789/);
    assert.doesNotMatch(errSafe, /secretToken123456789/);

    const logMasked = maskPii({
      customer_name: 'Priya Iyer',
      phone: '9988776655',
      email: 'priya@test.com',
      authorization: 'Bearer topsecret',
      address: { line1: '101 Park Street', city: 'Kolkata', pincode: '700016' },
    });
    assert.doesNotMatch(logMasked.phone, /998877/);
    assert.notEqual(logMasked.email, 'priya@test.com');
    assert.notEqual(logMasked.address.line1, '101 Park Street');
    assert.equal(logMasked.address.city, 'Kolkata');
  });

  it('detects all STOP/UNSUBSCRIBE/multilingual variations deterministically including 100% of dataset opt_out cases', () => {
    const positives = [
      'STOP',
      '  stop  ',
      'Stop!',
      'UNSUBSCRIBE',
      '  unsubscribe. ',
      'OPT OUT',
      'opt-out',
      'DND',
      'stop bhejna band karo',
      'message bhejna band karo',
      'संदेश बंद करो',
      'मैसेज मत भेजो',
      'செய்தி அனுப்புவதை நிறுத்து',
      'மெசேஜ் வேண்டாம்',
    ];
    for (const msg of positives) {
      assert.equal(isStopMessage(msg), true, `Expected opt-out match for: ${msg}`);
    }

    const negatives = [
      'Please stop by tomorrow morning',
      'Stop at the gate and call me',
      'I want to reschedule',
    ];
    for (const msg of negatives) {
      assert.equal(isStopMessage(msg), false, `Unexpected opt-out match for: ${msg}`);
    }

    // Verify against all real opt_out cases in Evaluation/Data/sample_conversations.jsonl
    const datasetPath = path.resolve(process.cwd(), '../Evaluation/Data/sample_conversations.jsonl');
    const items = fs
      .readFileSync(datasetPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const optOuts = items.filter((x) => x.gold?.action === 'opt_out');
    assert.equal(optOuts.length, 15);
    for (const sample of optOuts) {
      assert.equal(
        isStopMessage(sample.customer_turns[0]),
        true,
        `Dataset case ${sample.conversation_id} missed STOP check: ${sample.customer_turns[0]}`
      );
    }
  });

  it('blocks false promises, compensation, delivery guarantees, and invented payment links', () => {
    assert.equal(violatesNoPromisePolicy('I will give you a discount of 20%.'), true);
    assert.equal(violatesNoPromisePolicy('We will issue you a refund immediately.'), true);
    assert.equal(violatesNoPromisePolicy('You will receive compensation for the delay.'), true);
    assert.equal(violatesNoPromisePolicy('We 100% guarantee delivery tomorrow morning.'), true);
    assert.equal(violatesNoPromisePolicy('We have approved free delivery for you.'), true);
    assert.equal(violatesNoPromisePolicy(getSafeNoPromiseReply('en')), false);
    assert.equal(violatesNoPromisePolicy(getSafeNoPromiseReply('hi')), false);
    assert.equal(violatesNoPromisePolicy(getSafeNoPromiseReply('hinglish')), false);
    assert.equal(violatesNoPromisePolicy(getSafeNoPromiseReply('ta')), false);

    assert.equal(containsInventedPaymentLink('Pay here: https://fake-pay.example/abc', []), true);
    assert.equal(
      containsInventedPaymentLink('Pay here: https://pay.tms.example/123', ['https://pay.tms.example/123']),
      false
    );
  });

  it('redacts PII and secrets inside errorHandler HTTP responses', () => {
    let statusCode = 0;
    let body = null;
    const mockRes = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
    };
    errorHandler(
      Object.assign(new Error('Invalid request for 9876543210 key tms_supersecretkey12345'), { statusCode: 400 }),
      {},
      mockRes,
      () => {}
    );
    assert.equal(statusCode, 400);
    assert.doesNotMatch(body.message, /9876543210/);
    assert.doesNotMatch(body.message, /tms_supersecretkey12345/);
  });
});

describe('M6 Integration: Compliance Enforcement, API Security & Secret Hygiene', () => {
  let server;
  let baseUrl;
  let prevOpKey;

  before(async () => {
    prevOpKey = env.OPERATOR_API_KEY;
    env.OPERATOR_API_KEY = 'm6-strong-operator-secret';
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    env.OPERATOR_API_KEY = prevOpKey;
    server.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      Shipment.deleteMany({}),
      Conversation.deleteMany({}),
      ShipmentEvent.deleteMany({}),
    ]);
  });

  const opHeaders = (role = 'operator', id = 'ops-compliance') => ({
    Authorization: 'Bearer m6-strong-operator-secret',
    'x-operator-role': role,
    'x-operator-id': id,
    'Content-Type': 'application/json',
  });

  it('blocks invented payment links emitted by LLM and scrubs PII from prompt', async () => {
    const stub = makeStubLlm([
      {
        language: 'en',
        detected_intent: 'clarify',
        failure_reason: 'COD_NOT_READY',
        customer_confirmed: false,
        reply: 'Please pay now at https://phishing-link.example/pay',
        proposed_action: { type: 'none' },
      },
    ]);
    const agent = new NdrConversationAgent({ llmClient: stub, log: silentLogger });
    const conv = await Conversation.create({ awb: 'M6-LINK-1', language: 'en', reasonCode: 'COD_NOT_READY' });
    const res = await agent.processCustomerMessage({
      conversation: conv,
      text: 'Can I pay online? My email is user@test.com and phone is 9876543210',
      shipmentService: {},
      knownPii: { phone: '9876543210', email: 'user@test.com' },
    });
    assert.doesNotMatch(stub.prompts[0], /9876543210/);
    assert.doesNotMatch(stub.prompts[0], /user@test\.com/);
    assert.doesNotMatch(res.reply, /phishing-link\.example/);
  });

  it('prevents operator replies after opt-out even across a different conversation on the same opted-out AWB', async () => {
    await Shipment.create({ awb: 'M6-OPTOUT-AWB', optedOut: true, status: 'NDR' });
    const conv = await Conversation.create({
      awb: 'M6-OPTOUT-AWB',
      status: 'human_takeover',
      humanTakeover: { active: true, operatorId: 'ops-1' },
      language: 'en',
    });

    const res = await fetch(`${baseUrl}/api/conversations/${conv._id}/operator-reply`, {
      method: 'POST',
      headers: opHeaders('operator'),
      body: JSON.stringify({ text: 'Trying to message opted-out customer' }),
    });
    assert.equal(res.status, 409);
    const json = await res.json();
    assert.equal(json.code, 'CONVERSATION_OPTED_OUT');
  });

  it('handles abusive and off-topic messages safely with zero TMS writes', async () => {
    let writes = 0;
    const svc = {
      scheduleReattempt: () => { writes += 1; },
      updateAddress: () => { writes += 1; },
      switchToPrepaid: () => { writes += 1; },
      confirmRTO: () => { writes += 1; },
      optOut: () => { writes += 1; },
    };

    const stub = makeStubLlm([
      {
        language: 'en',
        detected_intent: 'close_politely',
        failure_reason: null,
        customer_confirmed: false,
        reply: 'I am sorry for the frustration. Please reach out to our support team anytime.',
        proposed_action: { type: 'none' },
      },
      {
        language: 'hinglish',
        detected_intent: 'redirect',
        failure_reason: null,
        customer_confirmed: false,
        reply: 'Main aapke order delivery ke liye help kar sakta hoon. Kya delivery kal schedule karein?',
        proposed_action: { type: 'none' },
      },
    ]);
    const agent = new NdrConversationAgent({ llmClient: stub, log: silentLogger });
    const c1 = await Conversation.create({ awb: 'M6-ABUSE', language: 'en' });
    const r1 = await agent.processCustomerMessage({ conversation: c1, text: 'You are useless idiots', shipmentService: svc });
    assert.equal(r1.status, 'closed_politely');

    const c2 = await Conversation.create({ awb: 'M6-OFFTOPIC', language: 'hinglish' });
    const r2 = await agent.processCustomerMessage({ conversation: c2, text: 'Aaj match kaun jeeta?', shipmentService: svc });
    assert.equal(r2.intent, 'redirect');
    assert.equal(writes, 0);
  });

  it('masks viewer-role conversation messages and never exposes secrets or tmsApiKeyRef in API responses', async () => {
    const conv = await Conversation.create({
      awb: 'M6-SEC-1',
      language: 'en',
      tmsApiKeyRef: 'hashed-ref-internal',
      messages: [
        { role: 'customer', text: 'Call me at 9876543210 or mail foo@bar.com', maskedText: 'Call me at [PHONE] or mail [EMAIL]' },
      ],
    });

    const viewerRes = await fetch(`${baseUrl}/api/conversations/${conv._id}`, {
      headers: opHeaders('viewer'),
    });
    assert.equal(viewerRes.status, 200);
    const viewerJson = await viewerRes.json();
    assert.equal('tmsApiKeyRef' in viewerJson.data, false);
    assert.doesNotMatch(viewerJson.data.messages[0].text, /9876543210/);
    assert.doesNotMatch(viewerJson.data.messages[0].text, /foo@bar\.com/);

    // Unauthenticated operator endpoints return 401
    for (const ep of [
      '/api/metrics/overview',
      '/api/shipments',
      '/api/conversations',
      '/api/brands',
      '/api/tms/sync/status',
    ]) {
      const r = await fetch(`${baseUrl}${ep}`);
      assert.equal(r.status, 401, `Expected 401 for unauthenticated ${ep}`);
    }

    // Health responses never expose secrets or base URLs
    const hText = await (await fetch(`${baseUrl}/api/health`)).text();
    const thText = await (await fetch(`${baseUrl}/api/tms/health`)).text();
    for (const txt of [hText, thText]) {
      assert.equal(redactSecrets(txt), txt);
      if (env.TMS_API_KEY) assert.equal(txt.includes(env.TMS_API_KEY), false);
      if (env.LLM_API_KEY) assert.equal(txt.includes(env.LLM_API_KEY), false);
      assert.equal(txt.includes('m6-strong-operator-secret'), false);
    }
    assert.equal('baseUrl' in JSON.parse(thText).tms, false);
  });

  it('persists inbound STOP message before TMS opt-out call even if TMS fails, and handles preexisting TMS opt-out without fabricating messages', async () => {
    const failingOptOutSvc = {
      async optOut() {
        // Confirm inbound STOP was ALREADY persisted in MongoDB before TMS call ran!
        const snapshot = await Conversation.findOne({ awb: 'M6-STOP-PERSIST' }).lean();
        assert.ok(snapshot);
        assert.equal(snapshot.messages.length, 1);
        assert.equal(snapshot.messages[0].role, 'customer');
        assert.equal(snapshot.messages[0].maskedText, 'STOP');
        throw Object.assign(new Error('TMS unavailable'), { code: 'TMS_SERVER_ERROR' });
      },
    };
    const stubLlm = makeStubLlm([]);
    const agent = new NdrConversationAgent({ llmClient: stubLlm, log: silentLogger });
    const conv = await Conversation.create({ awb: 'M6-STOP-PERSIST', language: 'en' });
    const stopRes = await agent.processCustomerMessage({
      conversation: conv,
      text: 'STOP',
      shipmentService: failingOptOutSvc,
    });
    assert.equal(stopRes.outcome.tmsConfirmed, false);
    const saved = await Conversation.findById(conv._id).lean();
    assert.equal(saved.messages[0].text, 'STOP');

    // Preexisting TMS opted_out: true must NOT fabricate messages or invoke LLM
    const preexistingSvc = {
      async getShipment(awb) {
        return {
          raw: {
            awb,
            status: 'NDR',
            opted_out: true,
            address: { city: 'Mumbai', pincode: '400013' },
            timeline: [{ at: '2026-12-23T06:08:33.381Z', event: 'CUSTOMER_OPTED_OUT', detail: '' }],
          },
        };
      },
    };
    const { conversation: preConv, openingReply } = await startConversationWithService({
      awb: 'M6-PREEXIST-OPT',
      shipmentService: preexistingSvc,
      ndrAgent: agent,
    });
    assert.equal(preConv.status, 'opted_out');
    assert.equal(preConv.outcome.status, 'preexisting_opt_out');
    assert.equal(preConv.outcome.tmsConfirmed, true);
    assert.equal(openingReply, null);
    assert.equal(preConv.messages.length, 0);
    assert.equal(stubLlm.prompts.length, 0);

    // Operator reply must still be rejected with 409
    const replyRes = await fetch(`${baseUrl}/api/conversations/${preConv._id}/operator-reply`, {
      method: 'POST',
      headers: opHeaders('operator'),
      body: JSON.stringify({ text: 'Hello' }),
    });
    assert.equal(replyRes.status, 409);
  });

  it('never bundles backend secrets inside Frontend/dist build output', () => {
    const distAssets = path.resolve(process.cwd(), '../Frontend/dist/assets');
    assert.equal(fs.existsSync(distAssets), true);
    const files = fs.readdirSync(distAssets);
    for (const f of files) {
      const content = fs.readFileSync(path.join(distAssets, f), 'utf8');
      if (env.TMS_API_KEY && env.TMS_API_KEY.length >= 8) {
        assert.equal(content.includes(env.TMS_API_KEY), false, `TMS_API_KEY leaked in ${f}`);
      }
      if (env.LLM_API_KEY && env.LLM_API_KEY.length >= 8) {
        assert.equal(content.includes(env.LLM_API_KEY), false, `LLM_API_KEY leaked in ${f}`);
      }
      assert.doesNotMatch(content, /tms_[a-zA-Z0-9]{20,}/);
      assert.doesNotMatch(content, /AIza[0-9A-Za-z_-]{20,}/);
    }
  });
});
