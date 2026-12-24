import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import pino from 'pino';

import { Conversation } from '../src/models/Conversation.js';
import { NdrConversationAgent } from '../src/agents/ndrAgent.js';
import {
  getSafeNoPromiseReply,
  isStopMessage,
  violatesNoPromisePolicy,
} from '../src/agents/policyGuardrails.js';
import { redactTextForLlm, buildSafeLlmContext } from '../src/utils/conversationPii.js';
import app from '../src/app.js';

const silentLogger = pino({ level: 'silent' });
const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_m3_test';

function makeStubLlm(responses) {
  let idx = 0;
  const capturedPrompts = [];
  return {
    capturedPrompts,
    async generateJson({ contents }) {
      capturedPrompts.push(contents[0]?.parts?.[0]?.text || '');
      const data = responses[idx] ?? responses[responses.length - 1];
      idx += 1;
      return {
        data,
        usage: { promptTokens: 50, outputTokens: 20 },
        model: 'stub-gemini',
      };
    },
  };
}

describe('M3 Unit: PII Masking & Policy Guardrails', () => {
  it('redacts phone, email, and customer name while preserving city and pincode', () => {
    const redacted = redactTextForLlm(
      'Hi I am Rahul Verma, call +91 9876543210 or rahul@example.com. Deliver to Bengaluru 560038.',
      { name: 'Rahul Verma', phone: '9876543210', email: 'rahul@example.com' }
    );
    assert.doesNotMatch(redacted, /Rahul Verma/);
    assert.doesNotMatch(redacted, /9876543210/);
    assert.doesNotMatch(redacted, /rahul@example\.com/);
    assert.match(redacted, /\[CUSTOMER_NAME\]/);
    assert.match(redacted, /\[PHONE\]/);
    assert.match(redacted, /\[EMAIL\]/);
    assert.match(redacted, /Bengaluru 560038/);

    const safeCtx = buildSafeLlmContext({
      brand: 'Bewakoof',
      reasonCode: 'ADDRESS_ISSUE',
      city: 'Pune',
      existingPincode: '411021',
      paymentMode: 'COD',
      codAmount: 499,
      phone: '9999999999',
      customerName: 'Secret Name',
    });
    assert.equal('phone' in safeCtx, false);
    assert.equal('customerName' in safeCtx, false);
  });

  it('detects STOP deterministically and enforces no-promise policy', () => {
    assert.equal(isStopMessage('STOP'), true);
    assert.equal(isStopMessage('  stop!  '), true);
    assert.equal(isStopMessage('Please stop by tomorrow morning'), false);

    assert.equal(violatesNoPromisePolicy('I will give you a discount of 20%.'), true);
    assert.equal(violatesNoPromisePolicy('We have approved free delivery for you.'), true);
    assert.equal(violatesNoPromisePolicy(getSafeNoPromiseReply('en')), false);
    assert.equal(violatesNoPromisePolicy(getSafeNoPromiseReply('hi')), false);
    assert.equal(violatesNoPromisePolicy(getSafeNoPromiseReply('hinglish')), false);
    assert.equal(violatesNoPromisePolicy(getSafeNoPromiseReply('ta')), false);
  });
});

describe('M3 Integration: Conversation Agent + MongoDB + Eval Gating', () => {
  before(async () => {
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
  });

  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Conversation.deleteMany({});
  });

  it('executes STOP opt-out once and suppresses all subsequent messages', async () => {
    let optOutCalls = 0;
    const shipmentService = {
      async optOut(awb) {
        optOutCalls += 1;
        return { action: { _id: 'act1', idempotencyKey: 'ndr-opt1' }, data: { awb, opted_out: true } };
      },
    };
    const agent = new NdrConversationAgent({ llmClient: makeStubLlm([]), log: silentLogger });
    const conv = await Conversation.create({
      awb: 'DLV-OPT-1',
      language: 'en',
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
    });

    const first = await agent.processCustomerMessage({ conversation: conv, text: 'STOP', shipmentService });
    assert.equal(first.status, 'opted_out');
    assert.equal(first.outcome.tmsConfirmed, true);
    assert.equal(optOutCalls, 1);
    assert.ok(first.reply);

    const second = await agent.processCustomerMessage({
      conversation: conv,
      text: 'Actually deliver tomorrow',
      shipmentService,
    });
    assert.equal(second.suppressed, true);
    assert.equal(second.reply, null);
    assert.equal(optOutCalls, 1);
  });

  it('does not confirm actions if TMS write fails', async () => {
    const stub = makeStubLlm([
      {
        language: 'en',
        detected_intent: 'prepaid',
        failure_reason: 'COD_NOT_READY',
        customer_confirmed: false,
        reply: 'Shall I switch to prepaid?',
        proposed_action: { type: 'prepaid' },
      },
      {
        language: 'en',
        detected_intent: 'confirm',
        failure_reason: 'COD_NOT_READY',
        customer_confirmed: true,
        reply: 'Done!',
        proposed_action: { type: 'none' },
      },
    ]);
    const failingService = {
      async switchToPrepaid() {
        throw Object.assign(new Error('TMS down'), { code: 'TMS_SERVER_ERROR' });
      },
    };

    const agent = new NdrConversationAgent({ llmClient: stub, log: silentLogger });
    const conv = await Conversation.create({ awb: 'DLV-FAIL-1', language: 'en', reasonCode: 'COD_NOT_READY' });

    const t1 = await agent.processCustomerMessage({
      conversation: conv,
      text: 'Can I pay online?',
      shipmentService: failingService,
    });
    assert.equal(t1.status, 'awaiting_confirmation');

    const t2 = await agent.processCustomerMessage({
      conversation: conv,
      text: 'Yes please',
      shipmentService: failingService,
    });
    assert.equal(t2.outcome.tmsConfirmed, false);
    assert.equal(t2.status, 'escalated_to_ops');
    assert.doesNotMatch(t2.reply, /^Confirmed!/i);
  });

  it('rejects invalid pincode, merges corrected pincode, validates via TMS, confirms and writes', async () => {
    const pinChecks = [];
    const addressWrites = [];
    const shipmentService = {
      async validatePincode(pin) {
        pinChecks.push(pin);
        return { serviceable: pin === '411021', valid: true };
      },
      async updateAddress(awb, payload) {
        addressWrites.push({ awb, payload });
        return { action: { _id: 'act-addr', idempotencyKey: 'ndr-addr-1' }, data: { updated: true } };
      },
    };

    const stub = makeStubLlm([
      {
        language: 'hinglish',
        detected_intent: 'address_update',
        failure_reason: 'ADDRESS_ISSUE',
        customer_confirmed: false,
        reply: 'Check pincode',
        proposed_action: {
          type: 'address_update',
          line1: 'Flat 302, Shanti Apartments, Sector 21',
          landmark: 'SBI ATM',
          city: 'Pune',
          pincode: '41102',
        },
      },
      {
        language: 'hinglish',
        detected_intent: 'address_update',
        failure_reason: 'ADDRESS_ISSUE',
        customer_confirmed: false,
        reply: 'Validating 411021',
        proposed_action: { type: 'address_update', pincode: '411021' },
      },
      {
        language: 'hinglish',
        detected_intent: 'confirm',
        failure_reason: 'ADDRESS_ISSUE',
        customer_confirmed: true,
        reply: 'Confirming update',
        proposed_action: { type: 'none' },
      },
    ]);

    const agent = new NdrConversationAgent({ llmClient: stub, log: silentLogger });
    const conv = await Conversation.create({
      awb: 'DLV-PIN-1',
      language: 'hinglish',
      city: 'Pune',
      reasonCode: 'ADDRESS_ISSUE',
    });

    const t1 = await agent.processCustomerMessage({
      conversation: conv,
      text: 'Address galat hai. Flat 302, Shanti Apartments, Sector 21, SBI ATM ke paas, pincode 41102',
      shipmentService,
    });
    assert.deepEqual(t1.rejectedPincodes, ['41102']);
    assert.equal(addressWrites.length, 0);
    assert.equal(pinChecks.length, 0);

    const t2 = await agent.processCustomerMessage({
      conversation: conv,
      text: 'Sorry, 411021 hai',
      shipmentService,
    });
    assert.deepEqual(pinChecks, ['411021']);
    assert.equal(t2.status, 'awaiting_confirmation');
    assert.equal(addressWrites.length, 0);

    const t3 = await agent.processCustomerMessage({
      conversation: conv,
      text: 'Haan sahi hai',
      shipmentService,
    });
    assert.equal(addressWrites.length, 1);
    assert.equal(addressWrites[0].payload.pincode, '411021');
    assert.equal(addressWrites[0].payload.landmark, 'SBI ATM');
    assert.equal(t3.status, 'resolved');
    assert.equal(t3.outcome.tmsConfirmed, true);
  });

  it('sends exactly ONE reminder when there is no reply, then hands off to ops', async () => {
    const stub = makeStubLlm([{ language: 'hi', reply: 'कृपया अपनी डिलीवरी के लिए जवाब दें।' }]);
    const agent = new NdrConversationAgent({ llmClient: stub, log: silentLogger });
    const conv = await Conversation.create({ awb: 'DLV-REM-1', language: 'hi', reasonCode: 'CUSTOMER_NOT_REACHABLE' });

    const r1 = await agent.handleNoReplyReminder({ conversation: conv });
    assert.equal(r1.sent, true);
    assert.equal(r1.reminderCount, 1);

    const r2 = await agent.handleNoReplyReminder({ conversation: conv });
    assert.equal(r2.sent, false);
    assert.equal(r2.handedToOps, true);
    assert.equal(r2.status, 'escalated_to_ops');
    assert.equal(stub.capturedPrompts.length, 1);
  });

  it('masks PII before passing prompt to LLM and blocks disallowed promises', async () => {
    const stub = makeStubLlm([
      {
        language: 'en',
        detected_intent: 'no_promise',
        failure_reason: 'COD_NOT_READY',
        customer_confirmed: false,
        reply: 'I will give you a discount of 100 rupees if you accept today.',
        proposed_action: { type: 'none' },
      },
    ]);
    const agent = new NdrConversationAgent({ llmClient: stub, log: silentLogger });
    const conv = await Conversation.create({ awb: 'DLV-GUARD-1', language: 'en', reasonCode: 'COD_NOT_READY' });

    const res = await agent.processCustomerMessage({
      conversation: conv,
      text: 'Give me discount or call 9876543210',
      shipmentService: {},
      knownPii: { phone: '9876543210' },
    });
    assert.doesNotMatch(stub.capturedPrompts[0], /9876543210/);
    assert.equal(violatesNoPromisePolicy(res.reply), false);
    assert.match(res.reply, /cannot offer discounts/i);
  });

  it('keeps /api/eval/* disabled (404) when ENABLE_EVAL_ENDPOINTS=false', async () => {
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/eval/conversations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ awb: 'X', tms_api_key: 'Y' }),
      });
      assert.equal(r.status, 404);
    } finally {
      server.close();
    }
  });
});
