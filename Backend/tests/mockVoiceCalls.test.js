import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import pino from 'pino';

import { Conversation } from '../src/models/Conversation.js';
import { Shipment } from '../src/models/Shipment.js';
import { ShipmentEvent } from '../src/models/ShipmentEvent.js';
import { VoiceCall } from '../src/models/VoiceCall.js';
import { VoiceCallService, VoiceCallError } from '../src/services/voiceCallService.js';
import { ReminderWorker } from '../src/services/reminderWorker.js';
import { TIMELINE_EVENTS, getShipmentTimelineEvents } from '../src/services/timelineService.js';
import { env } from '../src/config/env.js';
import app from '../src/app.js';

const silentLogger = pino({ level: 'silent' });
const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_mock_voice_test';
const DEVANAGARI_RE = /[\u0900-\u097F]/;
const TAMIL_RE = /[\u0B80-\u0BFF]/;

describe('Mock Outbound Voice Calls: Service, Rules, Scripts & API', () => {
  let server;
  let baseUrl;
  let prevKey;
  let voiceService;

  before(async () => {
    prevKey = env.OPERATOR_API_KEY;
    env.OPERATOR_API_KEY = 'voice-test-secret';
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    await VoiceCall.init();
    voiceService = new VoiceCallService({ log: silentLogger });
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    env.OPERATOR_API_KEY = prevKey;
    server.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      Conversation.deleteMany({}),
      Shipment.deleteMany({}),
      ShipmentEvent.deleteMany({}),
      VoiceCall.deleteMany({}),
    ]);
  });

  const opHeaders = (role = 'operator') => ({
    Authorization: 'Bearer voice-test-secret',
    'x-operator-role': role,
    'Content-Type': 'application/json',
  });

  it('completes a successful mock call in native Hindi Devanagari and Tamil scripts and records timeline events', async () => {
    const hiConv = await Conversation.create({
      awb: 'VC-HI-1',
      brand: 'Wakefit',
      language: 'hi',
      status: 'active',
    });
    const hiCall = await voiceService.initiateMockCall({
      conversationId: hiConv._id,
      scenario: 'confirm_delivery',
    });
    assert.equal(hiCall.isMock, true);
    assert.equal(hiCall.status, 'completed');
    assert.equal(hiCall.outcome, 'delivery_confirmed');
    assert.equal(hiCall.requiresConfirmation, true);
    assert.match(hiCall.transcript[0].text, DEVANAGARI_RE);
    assert.match(hiCall.transcript[1].text, DEVANAGARI_RE);

    const hiEvents = await getShipmentTimelineEvents('VC-HI-1');
    assert.ok(hiEvents.some((e) => e.eventType === TIMELINE_EVENTS.VOICE_CALL_INITIATED));
    assert.ok(hiEvents.some((e) => e.eventType === TIMELINE_EVENTS.VOICE_CALL_ANSWERED));
    assert.ok(hiEvents.some((e) => e.eventType === TIMELINE_EVENTS.VOICE_CALL_COMPLETED));

    const taConv = await Conversation.create({
      awb: 'VC-TA-1',
      brand: 'Plum',
      language: 'ta',
      status: 'active',
    });
    const taCall = await voiceService.initiateMockCall({
      conversationId: taConv._id,
      scenario: 'never_ordered',
    });
    assert.equal(taCall.outcome, 'rto_requested');
    assert.match(taCall.transcript[0].text, TAMIL_RE);
    const taAfter = await Conversation.findById(taConv._id).lean();
    assert.equal(taAfter.pendingAction.type, 'rto');
    assert.equal(taAfter.status, 'awaiting_confirmation');
  });

  it('handles no_answer (escalates to ops) and failed call scenarios cleanly', async () => {
    const cNoAns = await Conversation.create({ awb: 'VC-NOANS', language: 'en', status: 'active' });
    const callNoAns = await voiceService.initiateMockCall({ conversationId: cNoAns._id, scenario: 'no_answer' });
    assert.equal(callNoAns.status, 'no_answer');
    assert.equal(callNoAns.outcome, 'no_answer_escalated');
    assert.equal((await Conversation.findById(cNoAns._id).lean()).status, 'escalated_to_ops');
    const noAnsEvents = await getShipmentTimelineEvents('VC-NOANS');
    assert.ok(noAnsEvents.some((e) => e.eventType === TIMELINE_EVENTS.VOICE_CALL_NO_ANSWER));

    const cFail = await Conversation.create({ awb: 'VC-FAIL', language: 'hinglish', status: 'active' });
    const callFail = await voiceService.initiateMockCall({ conversationId: cFail._id, scenario: 'failed' });
    assert.equal(callFail.status, 'failed');
    assert.equal(callFail.failureReason, 'SIMULATED_CARRIER_FAILURE');
    assert.equal((await Conversation.findById(cFail._id).lean()).status, 'escalated_to_ops');
    const failEvents = await getShipmentTimelineEvents('VC-FAIL');
    assert.ok(failEvents.some((e) => e.eventType === TIMELINE_EVENTS.VOICE_CALL_FAILED));
  });

  it('prevents duplicate calls for the same conversation and reminder cycle', async () => {
    const conv = await Conversation.create({ awb: 'VC-DUP', language: 'en', status: 'active' });
    await voiceService.initiateMockCall({ conversationId: conv._id, scenario: 'reschedule_slot' });
    await assert.rejects(
      () => voiceService.initiateMockCall({ conversationId: conv._id, scenario: 'address_correction' }),
      (err) => err instanceof VoiceCallError && err.code === 'VOICE_CALL_DUPLICATE'
    );
    assert.equal(await VoiceCall.countDocuments({ awb: 'VC-DUP' }), 1);
  });

  it('suppresses calls for opted-out, human takeover, and resolved/closed cases', async () => {
    const cOpt = await Conversation.create({ awb: 'VC-OPT', language: 'en', status: 'opted_out' });
    await assert.rejects(
      () => voiceService.initiateMockCall({ conversationId: cOpt._id }),
      (err) => err.code === 'VOICE_CALL_OPTED_OUT'
    );

    await Shipment.create({ awb: 'VC-SHIP-OPT', optedOut: true, status: 'NDR' });
    const cShipOpt = await Conversation.create({ awb: 'VC-SHIP-OPT', language: 'en', status: 'active' });
    await assert.rejects(
      () => voiceService.initiateMockCall({ conversationId: cShipOpt._id }),
      (err) => err.code === 'VOICE_CALL_OPTED_OUT'
    );

    const cTakeover = await Conversation.create({
      awb: 'VC-TAKEOVER',
      language: 'en',
      status: 'human_takeover',
      humanTakeover: { active: true, operatorId: 'op-1' },
    });
    await assert.rejects(
      () => voiceService.initiateMockCall({ conversationId: cTakeover._id }),
      (err) => err.code === 'VOICE_CALL_HUMAN_TAKEOVER'
    );

    const cResolved = await Conversation.create({ awb: 'VC-RESOLVED', language: 'en', status: 'resolved' });
    await assert.rejects(
      () => voiceService.initiateMockCall({ conversationId: cResolved._id }),
      (err) => err.code === 'VOICE_CALL_CASE_CLOSED'
    );
  });

  it('exposes authenticated voice-call API endpoints and accurate dashboard stats', async () => {
    const c1 = await Conversation.create({ awb: 'VC-API-1', language: 'en', status: 'active' });
    const c2 = await Conversation.create({ awb: 'VC-API-2', language: 'hi', status: 'active' });

    // Unauthorized -> 401
    assert.equal((await fetch(`${baseUrl}/api/voice-calls/stats`)).status, 401);

    // Viewer cannot initiate call -> 403
    assert.equal(
      (await fetch(`${baseUrl}/api/voice-calls/mock`, {
        method: 'POST',
        headers: opHeaders('viewer'),
        body: JSON.stringify({ conversationId: String(c1._id), scenario: 'confirm_delivery' }),
      })).status,
      403
    );

    const r1 = await fetch(`${baseUrl}/api/voice-calls/mock`, {
      method: 'POST',
      headers: opHeaders('operator'),
      body: JSON.stringify({ conversationId: String(c1._id), scenario: 'address_correction' }),
    });
    assert.equal(r1.status, 201);
    const createdId = (await r1.json()).data._id;

    await fetch(`${baseUrl}/api/voice-calls/mock`, {
      method: 'POST',
      headers: opHeaders('operator'),
      body: JSON.stringify({ conversationId: String(c2._id), scenario: 'no_answer' }),
    });

    const stats = await (await fetch(`${baseUrl}/api/voice-calls/stats`, { headers: opHeaders('viewer') })).json();
    assert.equal(stats.stats.totalCalls, 2);
    assert.equal(stats.stats.answeredCalls, 1);
    assert.equal(stats.stats.missedCalls, 1);
    assert.equal(stats.stats.completedCalls, 1);
    assert.equal(stats.stats.callSuccessRate, 50);

    const detail = await fetch(`${baseUrl}/api/voice-calls/${createdId}`, { headers: opHeaders('viewer') });
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).data.isMock, true);
  });

  it('supports dev-only testMode for multiple scenarios on the same conversation and blocks it in production', async () => {
    const prevNodeEnv = env.NODE_ENV;
    const prevAllowTest = env.ALLOW_VOICE_TEST_MODE;
    const conv = await Conversation.create({ awb: 'VC-TESTMODE', language: 'en', status: 'active' });

    try {
      // Disabled when ALLOW_VOICE_TEST_MODE=false
      env.NODE_ENV = 'development';
      env.ALLOW_VOICE_TEST_MODE = false;
      await assert.rejects(
        () => voiceService.initiateMockCall({ conversationId: conv._id, scenario: 'no_answer', testMode: true }),
        (err) => err instanceof VoiceCallError && err.code === 'VOICE_TEST_MODE_DISABLED' && err.statusCode === 403
      );

      // Hard-blocked in production EVEN if ALLOW_VOICE_TEST_MODE=true
      env.NODE_ENV = 'production';
      env.ALLOW_VOICE_TEST_MODE = true;
      await assert.rejects(
        () => voiceService.initiateMockCall({ conversationId: conv._id, scenario: 'no_answer', testMode: true }),
        (err) => err instanceof VoiceCallError && err.code === 'VOICE_TEST_MODE_DISABLED' && err.statusCode === 403
      );

      // Enabled in development with ALLOW_VOICE_TEST_MODE=true
      env.NODE_ENV = 'development';
      env.ALLOW_VOICE_TEST_MODE = true;

      const t1 = await voiceService.initiateMockCall({
        conversationId: conv._id,
        scenario: 'no_answer',
        testMode: true,
      });
      const t2 = await voiceService.initiateMockCall({
        conversationId: conv._id,
        scenario: 'confirm_delivery',
        testMode: true,
      });
      const t3 = await voiceService.initiateMockCall({
        conversationId: conv._id,
        scenario: 'failed',
        testMode: true,
      });

      assert.equal(t1.isTestCall, true);
      assert.equal(t2.isTestCall, true);
      assert.equal(t3.isTestCall, true);
      assert.equal(t1.attemptNumber, 1);
      assert.equal(t2.attemptNumber, 2);
      assert.equal(t3.attemptNumber, 3);
      assert.equal(await VoiceCall.countDocuments({ awb: 'VC-TESTMODE', isTestCall: true }), 3);

      // Test calls must NOT lock the conversation into escalated_to_ops
      assert.equal((await Conversation.findById(conv._id).lean()).status, 'active');

      // Test mode must STILL respect opt-out, human takeover, and resolved protections
      const optConv = await Conversation.create({ awb: 'VC-TM-OPT', language: 'en', status: 'opted_out' });
      await assert.rejects(
        () => voiceService.initiateMockCall({ conversationId: optConv._id, scenario: 'confirm_delivery', testMode: true }),
        (err) => err.code === 'VOICE_CALL_OPTED_OUT'
      );
      const takeConv = await Conversation.create({
        awb: 'VC-TM-TAKE',
        language: 'en',
        status: 'human_takeover',
        humanTakeover: { active: true },
      });
      await assert.rejects(
        () => voiceService.initiateMockCall({ conversationId: takeConv._id, scenario: 'confirm_delivery', testMode: true }),
        (err) => err.code === 'VOICE_CALL_HUMAN_TAKEOVER'
      );
      const resConv = await Conversation.create({ awb: 'VC-TM-RES', language: 'en', status: 'resolved' });
      await assert.rejects(
        () => voiceService.initiateMockCall({ conversationId: resConv._id, scenario: 'confirm_delivery', testMode: true }),
        (err) => err.code === 'VOICE_CALL_CASE_CLOSED'
      );

      // Normal duplicate protection remains intact and receives sequential attempt number #4!
      const normalCall = await voiceService.initiateMockCall({
        conversationId: conv._id,
        scenario: 'reschedule_slot',
        testMode: false,
      });
      assert.equal(normalCall.isTestCall, false);
      assert.equal(normalCall.attemptNumber, 4);
      await assert.rejects(
        () => voiceService.initiateMockCall({ conversationId: conv._id, scenario: 'address_correction', testMode: false }),
        (err) => err.code === 'VOICE_CALL_DUPLICATE'
      );
    } finally {
      env.NODE_ENV = prevNodeEnv;
      env.ALLOW_VOICE_TEST_MODE = prevAllowTest;
    }
  });

  it('supports busy scenario with timeline event, escalation, duplicate and safety protections', async () => {
    const conv = await Conversation.create({ awb: 'VC-BUSY-1', language: 'en', status: 'active' });
    const call = await voiceService.initiateMockCall({ conversationId: conv._id, scenario: 'busy' });
    assert.equal(call.status, 'busy');
    assert.equal(call.outcome, 'line_busy_escalated');
    assert.equal(call.failureReason, 'SIMULATED_LINE_BUSY');
    assert.equal(call.durationSeconds, 0);
    assert.equal(call.transcript.length, 0);
    assert.deepEqual(
      call.stateHistory.map((h) => h.status),
      ['initiated', 'ringing', 'busy']
    );
    assert.equal((await Conversation.findById(conv._id).lean()).status, 'escalated_to_ops');

    const events = await getShipmentTimelineEvents('VC-BUSY-1');
    assert.ok(events.some((e) => e.eventType === TIMELINE_EVENTS.VOICE_CALL_BUSY));
    assert.ok(events.some((e) => e.eventType === TIMELINE_EVENTS.VOICE_CALL_INITIATED));

    // Duplicate blocked
    await assert.rejects(
      () => voiceService.initiateMockCall({ conversationId: conv._id, scenario: 'busy' }),
      (err) => err instanceof VoiceCallError && err.code === 'VOICE_CALL_DUPLICATE'
    );

    // Opt-out and takeover remain strictly blocked for busy scenario
    const optConv = await Conversation.create({ awb: 'VC-BUSY-OPT', language: 'en', status: 'opted_out' });
    await assert.rejects(
      () => voiceService.initiateMockCall({ conversationId: optConv._id, scenario: 'busy' }),
      (err) => err.code === 'VOICE_CALL_OPTED_OUT'
    );
    const takeConv = await Conversation.create({
      awb: 'VC-BUSY-TAKE',
      language: 'en',
      status: 'human_takeover',
      humanTakeover: { active: true },
    });
    await assert.rejects(
      () => voiceService.initiateMockCall({ conversationId: takeConv._id, scenario: 'busy' }),
      (err) => err.code === 'VOICE_CALL_HUMAN_TAKEOVER'
    );
  });

  it('separates test-call stats from normal mock-call stats and exposes called-conversations independently of filters', async () => {
    const prevNodeEnv = env.NODE_ENV;
    const prevAllowTest = env.ALLOW_VOICE_TEST_MODE;
    env.NODE_ENV = 'development';
    env.ALLOW_VOICE_TEST_MODE = true;

    try {
      const cCompleted = await Conversation.create({ awb: 'VC-SEP-1', language: 'en', status: 'active' });
      const cBusy = await Conversation.create({ awb: 'VC-SEP-2', language: 'hi', status: 'active' });
      const cTestOnly = await Conversation.create({ awb: 'VC-SEP-3', language: 'ta', status: 'active' });

      await voiceService.initiateMockCall({ conversationId: cCompleted._id, scenario: 'confirm_delivery', testMode: false });
      await voiceService.initiateMockCall({ conversationId: cBusy._id, scenario: 'busy', testMode: false });
      await voiceService.initiateMockCall({ conversationId: cTestOnly._id, scenario: 'failed', testMode: true });
      await voiceService.initiateMockCall({ conversationId: cTestOnly._id, scenario: 'confirm_delivery', testMode: true });

      const statsRes = await (await fetch(`${baseUrl}/api/voice-calls/stats`, { headers: opHeaders('viewer') })).json();
      // Normal stats exclude the 2 dev test calls
      assert.equal(statsRes.stats.totalCalls, 2);
      assert.equal(statsRes.stats.answeredCalls, 1);
      assert.equal(statsRes.stats.completedCalls, 1);
      assert.equal(statsRes.stats.busyCalls, 1);
      assert.equal(statsRes.stats.failedCalls, 0);
      assert.equal(statsRes.stats.callSuccessRate, 50);
      // Test stats isolated
      assert.equal(statsRes.stats.testCalls, 2);
      assert.equal(statsRes.stats.testStats.totalCalls, 2);
      assert.equal(statsRes.stats.testStats.failedCalls, 1);
      assert.equal(statsRes.stats.testStats.answeredCalls, 1);
      assert.equal(statsRes.stats.testStats.completedCalls, 1);
      assert.equal(statsRes.stats.testStats.callSuccessRate, 50);

      // Unauthenticated -> 401
      assert.equal((await fetch(`${baseUrl}/api/voice-calls/called-conversations`)).status, 401);

      // Independently returns ONLY non-test called conversation IDs
      const calledRes = await (
        await fetch(`${baseUrl}/api/voice-calls/called-conversations`, { headers: opHeaders('viewer') })
      ).json();
      assert.deepEqual(
        [...calledRes.conversationIds].sort(),
        [String(cCompleted._id), String(cBusy._id)].sort()
      );
      assert.ok(!calledRes.conversationIds.includes(String(cTestOnly._id)));

      // History filter=failed does NOT change called-conversations result
      const failedList = await (
        await fetch(`${baseUrl}/api/voice-calls?status=failed`, { headers: opHeaders('viewer') })
      ).json();
      assert.equal(failedList.data.length, 1);
      assert.equal(failedList.data[0].status, 'failed');
    } finally {
      env.NODE_ENV = prevNodeEnv;
      env.ALLOW_VOICE_TEST_MODE = prevAllowTest;
    }
  });

  it('prevents ReminderWorker from escalating conversations with completed voice calls or VOICE_CALL_DUPLICATE', async () => {
    const oldSentAt = new Date(Date.now() - 4 * 60 * 60 * 1000);

    const cConfirm = await Conversation.create({
      awb: 'VC-REM-CONFIRM',
      language: 'hi',
      status: 'active',
      reminderCount: 1,
      reminderSentAt: oldSentAt,
      lastOutboundAt: oldSentAt,
      reminderState: { status: 'sent', sentAt: oldSentAt },
    });
    const cSlot = await Conversation.create({
      awb: 'VC-REM-SLOT',
      language: 'en',
      status: 'active',
      reminderCount: 1,
      reminderSentAt: oldSentAt,
      lastOutboundAt: oldSentAt,
      reminderState: { status: 'sent', sentAt: oldSentAt },
    });
    const cRto = await Conversation.create({
      awb: 'VC-REM-RTO',
      language: 'ta',
      status: 'active',
      reminderCount: 1,
      reminderSentAt: oldSentAt,
      lastOutboundAt: oldSentAt,
      reminderState: { status: 'sent', sentAt: oldSentAt },
    });

    await voiceService.initiateMockCall({ conversationId: cConfirm._id, scenario: 'confirm_delivery' });
    await voiceService.initiateMockCall({ conversationId: cSlot._id, scenario: 'reschedule_slot' });
    await voiceService.initiateMockCall({ conversationId: cRto._id, scenario: 'never_ordered' });

    const cDupErr = await Conversation.create({
      awb: 'VC-REM-DUPERR',
      language: 'en',
      status: 'awaiting_confirmation',
      reminderCount: 1,
      reminderSentAt: oldSentAt,
      lastOutboundAt: oldSentAt,
      reminderState: { status: 'sent', sentAt: oldSentAt },
    });

    // Inject a stub voice service that throws VOICE_CALL_DUPLICATE directly to test the catch path
    const stubVoiceDup = {
      async initiateMockCall({ conversationId }) {
        if (String(conversationId) === String(cDupErr._id)) {
          throw new VoiceCallError('Duplicate', { code: 'VOICE_CALL_DUPLICATE', statusCode: 409 });
        }
        return voiceService.initiateMockCall({ conversationId });
      },
      getLatestNonTestCallForConversation: (id) =>
        String(id) === String(cDupErr._id)
          ? Promise.resolve(null)
          : voiceService.getLatestNonTestCallForConversation(id),
    };

    const worker = new ReminderWorker({
      voiceCallService: stubVoiceDup,
      enableMockVoiceFollowup: true,
      escalationDelayMs: 60 * 60 * 1000,
      log: silentLogger,
    });

    await worker.runOnce({ now: new Date() });

    const afterConfirm = await Conversation.findById(cConfirm._id).lean();
    assert.equal(afterConfirm.status, 'awaiting_confirmation');
    assert.equal(afterConfirm.pendingAction.type, 'reattempt');
    assert.equal(afterConfirm.reminderState.status, 'skipped');

    const afterSlot = await Conversation.findById(cSlot._id).lean();
    assert.equal(afterSlot.status, 'active');
    assert.equal(afterSlot.pendingAction.type, 'reattempt');
    assert.equal(afterSlot.reminderState.status, 'skipped');

    const afterRto = await Conversation.findById(cRto._id).lean();
    assert.equal(afterRto.status, 'awaiting_confirmation');
    assert.equal(afterRto.pendingAction.type, 'rto');
    assert.equal(afterRto.reminderState.status, 'skipped');

    const afterDupErr = await Conversation.findById(cDupErr._id).lean();
    assert.equal(afterDupErr.status, 'awaiting_confirmation');
    assert.equal(afterDupErr.reminderState.status, 'skipped');
  });
});
