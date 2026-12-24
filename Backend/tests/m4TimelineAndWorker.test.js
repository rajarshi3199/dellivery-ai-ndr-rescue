import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import pino from 'pino';

import { Shipment } from '../src/models/Shipment.js';
import { TMSAction } from '../src/models/TMSAction.js';
import { ShipmentEvent } from '../src/models/ShipmentEvent.js';
import { PollState } from '../src/models/PollState.js';
import { Conversation } from '../src/models/Conversation.js';
import { TmsClient } from '../src/integrations/tms/tmsClient.js';
import { ShipmentService } from '../src/services/shipmentService.js';
import { NdrPollingService } from '../src/services/ndrPollingService.js';
import { ReminderWorker } from '../src/services/reminderWorker.js';
import {
  TIMELINE_EVENTS,
  getShipmentTimelineEvents,
  recordTimelineEvent,
} from '../src/services/timelineService.js';
import { NdrConversationAgent } from '../src/agents/ndrAgent.js';
import { startConversationWithService } from '../src/controllers/conversationController.js';
import { env } from '../src/config/env.js';
import app from '../src/app.js';

const silentLogger = pino({ level: 'silent' });
const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_m4_test';

function makeMockTmsServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const url = new URL(req.url, 'http://127.0.0.1');
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      await handler({ req, res, url, body, headers: req.headers });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
  });
}

function sendJson(res, status, data) {
  const txt = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(txt) });
  res.end(txt);
}

function makeStubLlm(responses) {
  let i = 0;
  return {
    async generateJson() {
      const data = responses[i] ?? responses[responses.length - 1];
      i += 1;
      return { data, usage: { promptTokens: 20, outputTokens: 10 }, model: 'stub' };
    },
  };
}

describe('M4: Timeline, Write-Back, Reminder Worker, Operator Takeover', () => {
  before(async () => {
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
  });

  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      Shipment.deleteMany({}),
      TMSAction.deleteMany({}),
      ShipmentEvent.deleteMany({}),
      PollState.deleteMany({}),
      Conversation.deleteMany({}),
    ]);
  });

  it('records all timeline event types, preserves UTC order, masks PII, and prevents duplicates/overwrites', async () => {
    const awb = 'AWB-TL-ALL';
    const base = new Date('2026-12-23T06:00:00.000Z');
    const types = Object.values(TIMELINE_EVENTS);

    for (let idx = 0; idx < types.length; idx += 1) {
      await recordTimelineEvent({
        dedupeKey: `fixed:${types[idx]}`,
        awb,
        eventType: types[idx],
        source: idx % 2 === 0 ? 'ai_agent' : 'tms',
        occurredAt: new Date(base.getTime() + idx * 1000),
        conversationId: 'conv-123',
        tmsActionId: types[idx].includes('writeback') ? 'act-999' : null,
        details: { customer_name: 'Aarav Sharma', phone: '9876543210', step: idx },
      });
    }

    // Attempt duplicate insert with altered details — must NOT overwrite historical event!
    const dup = await recordTimelineEvent({
      dedupeKey: 'fixed:ndr_event_received',
      awb,
      eventType: TIMELINE_EVENTS.NDR_EVENT_RECEIVED,
      source: 'tms',
      occurredAt: new Date(base.getTime() + 999999),
      details: { step: 999, tampered: true },
    });
    assert.equal(dup.inserted, false);

    const asc = await getShipmentTimelineEvents(awb, { order: 'asc' });
    assert.equal(asc.length, types.length);
    assert.equal(asc[0].eventType, types[0]);
    assert.equal(asc[0].details.step, 0);
    assert.equal(asc[0].details.tampered, undefined);
    assert.notEqual(asc[0].details.customer_name, 'Aarav Sharma');
    assert.doesNotMatch(asc[0].details.phone, /987654/);
    assert.equal(asc[0].conversationId, 'conv-123');
    assert.ok(asc[0].occurredAt instanceof Date);

    const desc = await getShipmentTimelineEvents(awb, { order: 'desc' });
    assert.equal(desc[0].eventType, types[types.length - 1]);
  });

  it('verifies all 5 TMS write-back services, idempotent retries, and succeeded/failed timeline entries', async () => {
    let failNextPrepaid = true;
    const keys = [];

    const { server, baseUrl } = await makeMockTmsServer(({ res, url, headers }) => {
      if (url.pathname.startsWith('/v1/pincodes/')) {
        return sendJson(res, 200, { pincode: '560001', valid: true, serviceable: true });
      }
      if (url.pathname === '/v1/shipments/AWB-WB-1/payment-mode' && failNextPrepaid) {
        keys.push({ path: url.pathname, key: headers['idempotency-key'] });
        failNextPrepaid = false;
        return sendJson(res, 500, { error: { code: 'ERR', message: 'transient' } });
      }
      keys.push({ path: url.pathname, key: headers['idempotency-key'] });
      return sendJson(res, 200, { awb: 'AWB-WB-1', status: 'UPDATED' });
    });

    try {
      const client = new TmsClient({
        config: { baseUrl, apiKey: 'test-key', maxRetries: 0 },
        logger: silentLogger,
      });
      const svc = new ShipmentService({
        tmsClient: client,
        clock: () => new Date('2026-12-23T06:00:00Z'),
      });

      await svc.scheduleReattempt('AWB-WB-1', { date: '2026-12-24', slot: 'morning', note: 'ok' }, { conversationId: 'c1' });
      await svc.updateAddress('AWB-WB-1', { line1: 'Road 1', landmark: 'Park', city: 'Bengaluru', pincode: '560001' }, { conversationId: 'c1' });
      await assert.rejects(() => svc.switchToPrepaid('AWB-WB-1', { conversationId: 'c1' }));
      await svc.switchToPrepaid('AWB-WB-1', { conversationId: 'c1' }); // retry reuses same key!
      await svc.confirmRTO('AWB-WB-1', 'Customer refused', { conversationId: 'c1' });
      await svc.optOut('AWB-WB-1', { conversationId: 'c1' });

      const prepaidKeys = keys.filter((k) => k.path.endsWith('/payment-mode')).map((k) => k.key);
      assert.equal(prepaidKeys.length, 2);
      assert.equal(prepaidKeys[0], prepaidKeys[1]);

      const events = await getShipmentTimelineEvents('AWB-WB-1', { order: 'asc' });
      assert.equal(events.filter((e) => e.eventType === TIMELINE_EVENTS.PINCODE_VALIDATED).length, 1);
      assert.equal(events.filter((e) => e.eventType === TIMELINE_EVENTS.TMS_WRITEBACK_FAILED).length, 1);
      assert.equal(events.filter((e) => e.eventType === TIMELINE_EVENTS.TMS_WRITEBACK_SUCCEEDED).length, 5);
      assert.ok(events.every((e) => e.awb === 'AWB-WB-1'));
    } finally {
      server.close();
    }
  });

  it('records ndr_event_received from NDR polling service', async () => {
    const { server, baseUrl } = await makeMockTmsServer(({ res }) =>
      sendJson(res, 200, {
        data: [
          {
            ndr_id: 'NDR-M4-1',
            awb: 'AWB-POLL-M4',
            reason_code: 'ADDRESS_ISSUE',
            attempted_at: '2026-12-23T05:00:00Z',
            customer: { name: 'Secret Person', phone: '9876543210' },
            address: { line1: '99 Lane', city: 'Pune', pincode: '411021' },
          },
        ],
        next_page: null,
        total: 1,
      })
    );
    try {
      const client = new TmsClient({ config: { baseUrl, apiKey: 'test', maxRetries: 0 }, logger: silentLogger });
      const poller = new NdrPollingService({ tmsClient: client, log: silentLogger });
      await poller.syncNdrEvents({ status: 'open' });
      const events = await getShipmentTimelineEvents('AWB-POLL-M4');
      assert.equal(events.length, 1);
      assert.equal(events[0].eventType, TIMELINE_EVENTS.NDR_EVENT_RECEIVED);
      assert.equal(events[0].actor, 'tms');
    } finally {
      server.close();
    }
  });

  it('runs automatic single reminder worker safely across restarts, suppresses STOP/takeover, and escalates', async () => {
    const llm = makeStubLlm([{ language: 'hi', reply: 'कृपया अपनी डिलीवरी पर जवाब दें।' }]);
    const agent = new NdrConversationAgent({ llmClient: llm, log: silentLogger });
    const oldOutbound = new Date('2026-12-23T04:00:00Z');
    const afterDelay = new Date('2026-12-23T05:00:00Z');
    const afterEscalate = new Date('2026-12-23T07:00:00Z');

    const dueConv = await Conversation.create({
      awb: 'AWB-REM-DUE',
      language: 'hi',
      status: 'active',
      lastOutboundAt: oldOutbound,
    });
    const optedOutConv = await Conversation.create({
      awb: 'AWB-REM-STOP',
      language: 'en',
      status: 'opted_out',
      lastOutboundAt: oldOutbound,
    });
    const takeoverConv = await Conversation.create({
      awb: 'AWB-REM-OPS',
      language: 'en',
      status: 'human_takeover',
      humanTakeover: { active: true, operatorId: 'op-1' },
      lastOutboundAt: oldOutbound,
    });

    // Simulate two separate worker instances (restart / concurrency safety)
    const workerA = new ReminderWorker({ ndrAgent: agent, reminderDelayMs: 30 * 60 * 1000, escalationDelayMs: 60 * 60 * 1000, log: silentLogger });
    const workerB = new ReminderWorker({ ndrAgent: agent, reminderDelayMs: 30 * 60 * 1000, escalationDelayMs: 60 * 60 * 1000, log: silentLogger });

    const [rA, rB] = await Promise.all([workerA.runOnce({ now: afterDelay }), workerB.runOnce({ now: afterDelay })]);
    assert.equal(rA.remindersSent + rB.remindersSent, 1);

    const refreshedDue = await Conversation.findById(dueConv._id).lean();
    assert.equal(refreshedDue.reminderCount, 1);
    assert.equal(refreshedDue.reminderState.status, 'sent');
    assert.equal((await Conversation.findById(optedOutConv._id).lean()).reminderCount, 0);
    assert.equal((await Conversation.findById(takeoverConv._id).lean()).reminderCount, 0);

    // Worker run after escalation delay escalates unanswered conversation without sending a second reminder
    const escRun = await workerA.runOnce({ now: afterEscalate });
    assert.equal(escRun.remindersSent, 0);
    assert.equal(escRun.escalated, 1);

    const finalDue = await Conversation.findById(dueConv._id).lean();
    assert.equal(finalDue.status, 'escalated_to_ops');
    assert.equal(finalDue.reminderCount, 1);

    const dueEvents = await getShipmentTimelineEvents('AWB-REM-DUE');
    assert.ok(dueEvents.some((e) => e.eventType === TIMELINE_EVENTS.REMINDER_SENT));
    assert.ok(dueEvents.some((e) => e.eventType === TIMELINE_EVENTS.CONVERSATION_CLOSED));
  });

  it('supports operator auth, conversation messages, takeover (suppresses AI), and resume', async () => {
    const prevKey = env.OPERATOR_API_KEY;
    env.OPERATOR_API_KEY = 'secret-op-key';

    const mockSvc = {
      async getShipment(awb) {
        return {
          raw: { awb, brand: 'Plum', status: 'NDR', payment_mode: 'COD', cod_amount: 500, address: { city: 'Mumbai', pincode: '400013' }, opted_out: false, timeline: [] },
        };
      },
    };
    const stubAgent = new NdrConversationAgent({
      llmClient: makeStubLlm([{ language: 'en', reply: 'Hi! Your delivery failed.' }]),
      log: silentLogger,
    });
    const { conversation } = await startConversationWithService({
      awb: 'AWB-OP-1',
      shipmentService: mockSvc,
      ndrAgent: stubAgent,
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    try {
      // Missing operator key -> 401
      const unauth = await fetch(`${base}/api/conversations/${conversation._id}/messages`);
      assert.equal(unauth.status, 401);

      // Viewer role rejected on takeover -> 403
      const forbidden = await fetch(`${base}/api/conversations/${conversation._id}/takeover`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer secret-op-key',
          'x-operator-role': 'viewer',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Check' }),
      });
      assert.equal(forbidden.status, 403);

      // Operator takeover -> 200
      const take = await fetch(`${base}/api/conversations/${conversation._id}/takeover`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer secret-op-key',
          'x-operator-role': 'operator',
          'x-operator-id': 'ops-rahul',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Complex address inquiry' }),
      });
      assert.equal(take.status, 200);
      const takeJson = await take.json();
      assert.equal(takeJson.conversationStatus, 'human_takeover');

      // Customer message during takeover must NOT trigger AI auto-reply
      const suppressed = await stubAgent.processCustomerMessage({
        conversation: await Conversation.findById(conversation._id),
        text: 'Hello, anyone there?',
        shipmentService: mockSvc,
      });
      assert.equal(suppressed.suppressed, true);
      assert.equal(suppressed.reason, 'human_takeover_active');

      // Messages endpoint returns full history
      const msgs = await fetch(`${base}/api/conversations/${conversation._id}/messages`, {
        headers: { Authorization: 'Bearer secret-op-key' },
      });
      assert.equal(msgs.status, 200);
      const msgsJson = await msgs.json();
      assert.ok(msgsJson.messages.length >= 2);

      // Operator resume -> 200
      const resume = await fetch(`${base}/api/conversations/${conversation._id}/resume`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer secret-op-key',
          'x-operator-role': 'operator',
          'x-operator-id': 'ops-rahul',
        },
      });
      assert.equal(resume.status, 200);
      assert.equal((await resume.json()).conversationStatus, 'active');

      // Timeline records creation, outbound, takeover, customer msg, and resume in order
      const tl = await fetch(`${base}/api/shipments/AWB-OP-1/timeline?order=asc`, {
        headers: { Authorization: 'Bearer secret-op-key' },
      });
      assert.equal(tl.status, 200);
      const tlJson = await tl.json();
      const eventTypes = tlJson.events.map((e) => e.eventType);
      assert.ok(eventTypes.includes(TIMELINE_EVENTS.CONVERSATION_CREATED));
      assert.ok(eventTypes.includes(TIMELINE_EVENTS.OUTBOUND_MESSAGE_SENT));
      assert.ok(eventTypes.includes(TIMELINE_EVENTS.HUMAN_TAKEOVER));
      assert.ok(eventTypes.includes(TIMELINE_EVENTS.CUSTOMER_MESSAGE_RECEIVED));
      assert.ok(eventTypes.includes(TIMELINE_EVENTS.CONVERSATION_RESUMED));
    } finally {
      env.OPERATOR_API_KEY = prevKey;
      server.close();
    }
  });
});
