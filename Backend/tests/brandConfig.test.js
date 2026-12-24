import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import pino from 'pino';

import { BrandConfig } from '../src/models/BrandConfig.js';
import { Conversation } from '../src/models/Conversation.js';
import { Shipment } from '../src/models/Shipment.js';
import { ShipmentEvent } from '../src/models/ShipmentEvent.js';
import { VoiceCall } from '../src/models/VoiceCall.js';
import { TmsClient } from '../src/integrations/tms/tmsClient.js';
import { ShipmentService } from '../src/services/shipmentService.js';
import { ReminderWorker } from '../src/services/reminderWorker.js';
import { VoiceCallService } from '../src/services/voiceCallService.js';
import { NdrConversationAgent } from '../src/agents/ndrAgent.js';
import { startConversationWithService } from '../src/controllers/conversationController.js';
import { isValidBrandKey, normalizeBrandKey } from '../src/utils/brandKey.js';
import { env } from '../src/config/env.js';
import app from '../src/app.js';

const silentLogger = pino({ level: 'silent' });
const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_brand_cfg_test';

function makeMockTmsServer(recordsByAwb) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const match = url.pathname.match(/^\/v1\/shipments\/([^/]+)$/);
      if (match) {
        const awb = decodeURIComponent(match[1]);
        const item = recordsByAwb[awb];
        if (!item) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(item));
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
  });
}

describe('Brand Configuration: Normalization, Validation, Conflict & Runtime Integration', () => {
  let server;
  let baseUrl;
  let prevKey;

  before(async () => {
    prevKey = env.OPERATOR_API_KEY;
    env.OPERATOR_API_KEY = 'brand-cfg-secret';
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([BrandConfig.init(), VoiceCall.init()]);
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
      BrandConfig.deleteMany({}),
      Conversation.deleteMany({}),
      Shipment.deleteMany({}),
      ShipmentEvent.deleteMany({}),
      VoiceCall.deleteMany({}),
    ]);
  });

  const opHeaders = (role = 'operator', id = 'ops-brand') => ({
    Authorization: 'Bearer brand-cfg-secret',
    'x-operator-role': role,
    'x-operator-id': id,
    'Content-Type': 'application/json',
  });

  it('normalizes brand keys consistently and rejects punctuation-only / empty names', () => {
    assert.equal(normalizeBrandKey('Wakefit'), 'wakefit');
    assert.equal(normalizeBrandKey('My Brand!'), 'my-brand');
    assert.equal(normalizeBrandKey('Bombay Shaving Co'), 'bombay-shaving-co');
    assert.equal(normalizeBrandKey('  Sugar   Cosmetics!!  '), 'sugar-cosmetics');
    assert.equal(normalizeBrandKey('my_brand-1'), 'my_brand-1');
    assert.equal(normalizeBrandKey('!!!'), '');
    assert.equal(normalizeBrandKey('---'), '');
    assert.equal(normalizeBrandKey('   '), '');

    assert.equal(isValidBrandKey('wakefit'), true);
    assert.equal(isValidBrandKey('my-brand'), true);
    assert.equal(isValidBrandKey(''), false);
    assert.equal(isValidBrandKey('---'), false);
    assert.equal(isValidBrandKey('___'), false);
  });

  it('enforces escalationDelayMinutes >= reminderDelayMinutes on both create and update', async () => {
    // Invalid create -> 400
    const badCreate = await fetch(`${baseUrl}/api/brands`, {
      method: 'POST',
      headers: opHeaders(),
      body: JSON.stringify({
        brandName: 'Wakefit',
        reminderDelayMinutes: 90,
        escalationDelayMinutes: 30,
      }),
    });
    assert.equal(badCreate.status, 400);

    // Valid equal boundary create -> 201
    const equalCreate = await fetch(`${baseUrl}/api/brands`, {
      method: 'POST',
      headers: opHeaders(),
      body: JSON.stringify({
        brandName: 'Wakefit',
        reminderDelayMinutes: 30,
        escalationDelayMinutes: 30,
      }),
    });
    assert.equal(equalCreate.status, 201);

    // Invalid update -> 400
    const badUpdate = await fetch(`${baseUrl}/api/brands/wakefit`, {
      method: 'PUT',
      headers: opHeaders(),
      body: JSON.stringify({
        brandName: 'Wakefit',
        reminderDelayMinutes: 120,
        escalationDelayMinutes: 60,
      }),
    });
    assert.equal(badUpdate.status, 400);

    // Valid update -> 200
    const okUpdate = await fetch(`${baseUrl}/api/brands/wakefit`, {
      method: 'PUT',
      headers: opHeaders(),
      body: JSON.stringify({
        brandName: 'Wakefit',
        reminderDelayMinutes: 45,
        escalationDelayMinutes: 90,
      }),
    });
    assert.equal(okUpdate.status, 200);
    assert.equal((await okUpdate.json()).data.escalationDelayMinutes, 90);
  });

  it('rejects duplicate brand creation with HTTP 409, rejects punctuation-only names, and allows explicit updates', async () => {
    // Punctuation-only name -> 400
    const badName = await fetch(`${baseUrl}/api/brands`, {
      method: 'POST',
      headers: opHeaders(),
      body: JSON.stringify({ brandName: '!!!' }),
    });
    assert.equal(badName.status, 400);

    const badPutKey = await fetch(`${baseUrl}/api/brands/${encodeURIComponent('!!!')}`, {
      method: 'PUT',
      headers: opHeaders(),
      body: JSON.stringify({ brandName: 'Valid' }),
    });
    assert.equal(badPutKey.status, 400);

    // Create "My Brand!" -> saved as my-brand
    const created = await fetch(`${baseUrl}/api/brands`, {
      method: 'POST',
      headers: opHeaders('operator', 'ops-first'),
      body: JSON.stringify({
        brandName: 'My Brand!',
        defaultLanguage: 'hi',
        reminderDelayMinutes: 20,
        escalationDelayMinutes: 60,
        noPromiseGuardrailEnabled: false,
      }),
    });
    assert.equal(created.status, 201);
    const createdJson = (await created.json()).data;
    assert.equal(createdJson.brandKey, 'my-brand');
    assert.equal(createdJson.defaultLanguage, 'hi');
    assert.equal(createdJson.noPromiseGuardrailEnabled, true);

    // Duplicate create with colliding slug -> 409 without overwriting
    const dup = await fetch(`${baseUrl}/api/brands`, {
      method: 'POST',
      headers: opHeaders('operator', 'ops-second'),
      body: JSON.stringify({
        brandName: 'My Brand',
        defaultLanguage: 'ta',
        reminderDelayMinutes: 90,
        escalationDelayMinutes: 120,
      }),
    });
    assert.equal(dup.status, 409);
    const dupJson = await dup.json();
    assert.equal(dupJson.code, 'BRAND_ALREADY_EXISTS');

    const stored = await BrandConfig.findOne({ brandKey: 'my-brand' }).lean();
    assert.equal(stored.defaultLanguage, 'hi');
    assert.equal(stored.updatedBy, 'ops-first');

    // Explicit PUT update works
    const upd = await fetch(`${baseUrl}/api/brands/my-brand`, {
      method: 'PUT',
      headers: opHeaders('operator', 'ops-editor'),
      body: JSON.stringify({
        brandName: 'My Brand!',
        defaultLanguage: 'hinglish',
        reminderDelayMinutes: 25,
        escalationDelayMinutes: 75,
      }),
    });
    assert.equal(upd.status, 200);
    const updJson = (await upd.json()).data;
    assert.equal(updJson.defaultLanguage, 'hinglish');
    assert.equal(updJson.updatedBy, 'ops-editor');
    assert.equal(updJson.noPromiseGuardrailEnabled, true);
  });

  it('applies brand defaultLanguage only when customer preference is missing, preserving isolation and global fallback', async () => {
    await BrandConfig.create({
      brandKey: 'plum',
      brandName: 'Plum',
      defaultLanguage: 'ta',
      reminderDelayMinutes: 30,
      escalationDelayMinutes: 60,
    });

    const tmsRecords = {
      'BC-PLUM-NOLANG': {
        awb: 'BC-PLUM-NOLANG',
        brand: 'Plum',
        status: 'NDR',
        payment_mode: 'COD',
        cod_amount: 499,
        address: { line1: 'Road', city: 'Chennai', pincode: '600001' },
        timeline: [{ at: '2026-12-23T06:00:00Z', event: 'DELIVERY_FAILED', detail: 'ADDRESS_ISSUE' }],
      },
      'BC-PLUM-EXPLICIT-HI': {
        awb: 'BC-PLUM-EXPLICIT-HI',
        brand: 'Plum',
        status: 'NDR',
        payment_mode: 'COD',
        cod_amount: 499,
        address: { line1: 'Road', city: 'Delhi', pincode: '110001' },
        timeline: [{ at: '2026-12-23T06:00:00Z', event: 'DELIVERY_FAILED', detail: 'ADDRESS_ISSUE' }],
      },
      'BC-UNCONF-BRAND': {
        awb: 'BC-UNCONF-BRAND',
        brand: 'Unknown Brand',
        status: 'NDR',
        payment_mode: 'COD',
        cod_amount: 399,
        address: { line1: 'Road', city: 'Mumbai', pincode: '400013' },
        timeline: [{ at: '2026-12-23T06:00:00Z', event: 'DELIVERY_FAILED', detail: 'COD_NOT_READY' }],
      },
    };
    await Shipment.create({
      awb: 'BC-PLUM-EXPLICIT-HI',
      preferredLanguage: 'hi',
      ndrStatus: 'open',
      rawSnapshot: { customer: { preferred_language: 'hi' } },
    });

    const mock = await makeMockTmsServer(tmsRecords);
    const stubLlm = {
      async generateJson({ contents }) {
        const p = contents[0]?.parts?.[0]?.text || '';
        const m = p.match(/Language:\s*"([^"]+)"/);
        const lang = m ? m[1] : 'en';
        return { data: { language: lang, reply: `Opening in ${lang}` }, usage: { promptTokens: 5, outputTokens: 5 } };
      },
    };

    try {
      const client = new TmsClient({ config: { baseUrl: mock.baseUrl, apiKey: 'k', maxRetries: 0 }, logger: silentLogger });
      const shipSvc = new ShipmentService({ tmsClient: client });
      const agent = new NdrConversationAgent({ llmClient: stubLlm, log: silentLogger });

      const plumNoLang = await startConversationWithService({ awb: 'BC-PLUM-NOLANG', shipmentService: shipSvc, ndrAgent: agent });
      assert.equal(plumNoLang.conversation.language, 'ta');

      const plumExplicitHi = await startConversationWithService({ awb: 'BC-PLUM-EXPLICIT-HI', shipmentService: shipSvc, ndrAgent: agent });
      assert.equal(plumExplicitHi.conversation.language, 'hi');

      const unconf = await startConversationWithService({ awb: 'BC-UNCONF-BRAND', shipmentService: shipSvc, ndrAgent: agent });
      assert.equal(unconf.conversation.language, 'en');
    } finally {
      mock.server.close();
    }
  });

  it('enforces per-brand reminderDelayMinutes and escalationDelayMinutes with isolation and 1-reminder limit', async () => {
    await BrandConfig.insertMany([
      {
        brandKey: 'fast-brand',
        brandName: 'Fast Brand',
        defaultLanguage: 'en',
        reminderDelayMinutes: 10,
        escalationDelayMinutes: 20,
      },
      {
        brandKey: 'slow-brand',
        brandName: 'Slow Brand',
        defaultLanguage: 'en',
        reminderDelayMinutes: 90,
        escalationDelayMinutes: 180,
      },
    ]);

    const t0 = new Date('2026-12-24T05:00:00.000Z');
    const cFast = await Conversation.create({ awb: 'RW-FAST', brand: 'Fast Brand', language: 'en', status: 'active', lastOutboundAt: t0 });
    const cSlow = await Conversation.create({ awb: 'RW-SLOW', brand: 'Slow Brand', language: 'en', status: 'active', lastOutboundAt: t0 });
    const cGlobal = await Conversation.create({ awb: 'RW-GLOBAL', brand: 'No Config Brand', language: 'en', status: 'active', lastOutboundAt: t0 });

    const stubAgent = {
      async generateReminderMessage() {
        return { language: 'en', reply: 'Friendly reminder.' };
      },
    };
    const worker = new ReminderWorker({
      ndrAgent: stubAgent,
      voiceCallService: null,
      enableMockVoiceFollowup: false,
      reminderDelayMs: 30 * 60_000,
      escalationDelayMs: 60 * 60_000,
      log: silentLogger,
    });

    // t = +15m: ONLY Fast Brand (10m) gets reminded
    await worker.runOnce({ now: new Date(t0.getTime() + 15 * 60_000) });
    assert.equal((await Conversation.findById(cFast._id).lean()).reminderCount, 1);
    assert.equal((await Conversation.findById(cSlow._id).lean()).reminderCount, 0);
    assert.equal((await Conversation.findById(cGlobal._id).lean()).reminderCount, 0);

    // t = +35m: Fast Brand (20m post-reminder) escalates, Global (30m default) gets reminded, Slow Brand (90m) untouched
    await worker.runOnce({ now: new Date(t0.getTime() + 35 * 60_000) });
    const fastAt35 = await Conversation.findById(cFast._id).lean();
    assert.equal(fastAt35.reminderCount, 1);
    assert.equal(fastAt35.status, 'escalated_to_ops');
    assert.equal((await Conversation.findById(cGlobal._id).lean()).reminderCount, 1);
    assert.equal((await Conversation.findById(cGlobal._id).lean()).status, 'active');
    assert.equal((await Conversation.findById(cSlow._id).lean()).reminderCount, 0);

    // t = +50m: Global still NOT escalated (needs 60m post-reminder), Fast still max 1 reminder
    await worker.runOnce({ now: new Date(t0.getTime() + 50 * 60_000) });
    assert.equal((await Conversation.findById(cFast._id).lean()).reminderCount, 1);
    assert.equal((await Conversation.findById(cGlobal._id).lean()).status, 'active');
    assert.equal((await Conversation.findById(cSlow._id).lean()).reminderCount, 0);
  });

  it('respects allowPrepaidSwitch and allowRtoConfirmation per brand in ndrAgent and voiceCallService', async () => {
    await BrandConfig.insertMany([
      {
        brandKey: 'strict-brand',
        brandName: 'Strict Brand',
        defaultLanguage: 'en',
        allowPrepaidSwitch: false,
        allowRtoConfirmation: false,
      },
      {
        brandKey: 'open-brand',
        brandName: 'Open Brand',
        defaultLanguage: 'en',
        allowPrepaidSwitch: true,
        allowRtoConfirmation: true,
      },
    ]);

    const tmsWrites = [];
    const mockShipSvc = {
      async switchToPrepaid() { tmsWrites.push('prepaid'); },
      async confirmRTO() { tmsWrites.push('rto'); },
    };
    const stubLlmPrepaid = {
      async generateJson() {
        return {
          data: {
            language: 'en',
            detected_intent: 'prepaid',
            customer_confirmed: false,
            reply: 'Let me switch it to prepaid.',
            proposed_action: { type: 'prepaid' },
          },
          usage: { promptTokens: 5, outputTokens: 5 },
        };
      },
    };

    const agent = new NdrConversationAgent({ llmClient: stubLlmPrepaid, log: silentLogger });
    const cStrict = await Conversation.create({ awb: 'BC-STRICT', brand: 'Strict Brand', language: 'en', status: 'active' });
    const resStrict = await agent.processCustomerMessage({
      conversation: cStrict,
      text: 'Can I pay online?',
      shipmentService: mockShipSvc,
    });
    assert.equal(resStrict.pendingAction.type, null);
    assert.match(resStrict.reply, /not enabled/i);
    assert.equal(tmsWrites.length, 0);

    const cOpen = await Conversation.create({ awb: 'BC-OPEN', brand: 'Open Brand', language: 'en', status: 'active' });
    const resOpen = await agent.processCustomerMessage({
      conversation: cOpen,
      text: 'Can I pay online?',
      shipmentService: mockShipSvc,
    });
    assert.equal(resOpen.pendingAction.type, 'prepaid');
    assert.equal(resOpen.status, 'awaiting_confirmation');

    // Voice call respects allowRtoConfirmation: false for Strict Brand only
    const voiceSvc = new VoiceCallService({ log: silentLogger });
    const vcStrict = await Conversation.create({ awb: 'BC-VC-STRICT', brand: 'Strict Brand', language: 'en', status: 'active' });
    const vcOpen = await Conversation.create({ awb: 'BC-VC-OPEN', brand: 'Open Brand', language: 'en', status: 'active' });

    const callStrict = await voiceSvc.initiateMockCall({ conversationId: vcStrict._id, scenario: 'never_ordered' });
    assert.equal(callStrict.requiresConfirmation, false);
    const afterStrict = await Conversation.findById(vcStrict._id).lean();
    assert.equal(afterStrict.status, 'escalated_to_ops');
    assert.equal(afterStrict.outcome.status, 'escalated_brand_policy');

    const callOpen = await voiceSvc.initiateMockCall({ conversationId: vcOpen._id, scenario: 'never_ordered' });
    assert.equal(callOpen.requiresConfirmation, true);
    const afterOpen = await Conversation.findById(vcOpen._id).lean();
    assert.equal(afterOpen.status, 'awaiting_confirmation');
    assert.equal(afterOpen.pendingAction.type, 'rto');
  });
});
