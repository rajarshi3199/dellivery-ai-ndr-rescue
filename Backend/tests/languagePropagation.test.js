import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import pino from 'pino';

import { Shipment } from '../src/models/Shipment.js';
import { ShipmentEvent } from '../src/models/ShipmentEvent.js';
import { Conversation } from '../src/models/Conversation.js';
import { VoiceCall } from '../src/models/VoiceCall.js';
import { TmsClient } from '../src/integrations/tms/tmsClient.js';
import { ShipmentService } from '../src/services/shipmentService.js';
import { NdrPollingService } from '../src/services/ndrPollingService.js';
import { VoiceCallService } from '../src/services/voiceCallService.js';
import { NdrConversationAgent } from '../src/agents/ndrAgent.js';
import { startConversationWithService } from '../src/controllers/conversationController.js';
import { TIMELINE_EVENTS } from '../src/services/timelineService.js';

const silentLogger = pino({ level: 'silent' });
const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_lang_prop_test';
const DEVANAGARI_RE = /[\u0900-\u097F]/;
const TAMIL_RE = /[\u0B80-\u0BFF]/;

function makeMockTmsServer(recordsByAwb) {
  const ndrItems = Object.values(recordsByAwb);
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/v1/ndr') {
        const body = JSON.stringify({ data: ndrItems, page: 1, per_page: 50, total: ndrItems.length, next_page: null });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(body);
      }
      const match = url.pathname.match(/^\/v1\/shipments\/([^/]+)$/);
      if (match) {
        const awb = decodeURIComponent(match[1]);
        const item = recordsByAwb[awb];
        if (!item) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
        }
        // Mirrors ACTUAL live GET /v1/shipments/{awb} response — NO customer object, NO preferred_language!
        const shipmentPayload = {
          awb: item.awb,
          brand: item.brand,
          status: 'NDR',
          payment_mode: 'COD',
          cod_amount: item.cod_amount,
          address: item.address,
          next_attempt: null,
          opted_out: false,
          timeline: [{ at: item.attempted_at, event: 'DELIVERY_FAILED', detail: item.reason_code }],
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(shipmentPayload));
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
  });
}

describe('Language Propagation Regression Suite (EN, HI, Hinglish, TA)', () => {
  before(async () => {
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    await VoiceCall.init();
  });

  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      Shipment.deleteMany({}),
      ShipmentEvent.deleteMany({}),
      Conversation.deleteMany({}),
      VoiceCall.deleteMany({}),
    ]);
  });

  it('preserves preferred_language through NDR poll -> getShipment -> Contact -> Agent -> MockVoiceProvider', async () => {
    const samples = {
      'LANG-EN': {
        ndr_id: 'NDR-EN',
        awb: 'LANG-EN',
        brand: 'Wakefit',
        reason_code: 'CUSTOMER_NOT_REACHABLE',
        attempt_no: 2,
        attempted_at: '2026-12-23T06:00:00Z',
        payment_mode: 'COD',
        cod_amount: 499,
        customer: { name: 'John Doe', phone: '9876543210', preferred_language: 'en' },
        address: { line1: '1 Main St', city: 'Mumbai', pincode: '400013' },
      },
      'LANG-HI': {
        ndr_id: 'NDR-HI',
        awb: 'LANG-HI',
        brand: 'Plum',
        reason_code: 'ADDRESS_ISSUE',
        attempt_no: 1,
        attempted_at: '2026-12-23T06:01:00Z',
        payment_mode: 'COD',
        cod_amount: 599,
        customer: { name: 'Aarav Sharma', phone: '9123456789', preferred_language: 'hi' },
        address: { line1: '2 Park Rd', city: 'Lucknow', pincode: '226010' },
      },
      'LANG-HINGLISH': {
        ndr_id: 'NDR-HL',
        awb: 'LANG-HINGLISH',
        brand: 'Bewakoof',
        reason_code: 'COD_NOT_READY',
        attempt_no: 2,
        attempted_at: '2026-12-23T06:02:00Z',
        payment_mode: 'COD',
        cod_amount: 699,
        customer: { name: 'Rohan Verma', phone: '9234567890', preferred_language: 'hinglish' },
        address: { line1: '3 MG Rd', city: 'Pune', pincode: '411021' },
      },
      'LANG-TA': {
        ndr_id: 'NDR-TA',
        awb: 'LANG-TA',
        brand: 'boAt',
        reason_code: 'CUSTOMER_NOT_REACHABLE',
        attempt_no: 2,
        attempted_at: '2026-12-23T06:03:00Z',
        payment_mode: 'COD',
        cod_amount: 799,
        customer: { name: 'Karthik Raj', phone: '9345678901', preferred_language: 'ta' },
        address: { line1: '4 Anna Salai', city: 'Chennai', pincode: '600001' },
      },
    };

    const { server, baseUrl } = await makeMockTmsServer(samples);
    const seenRequestedLangs = [];
    const stubLlm = {
      async generateJson({ contents }) {
        const prompt = contents[0]?.parts?.[0]?.text || '';
        const m = prompt.match(/Language:\s*"([^"]+)"/);
        const lang = m ? m[1] : 'en';
        seenRequestedLangs.push(lang);
        const replyByLang = {
          en: 'Hello! Your delivery attempt failed. How can we help?',
          hi: 'नमस्ते! आपकी डिलीवरी का प्रयास सफल नहीं हो सका। कृपया बताएं आप क्या चाहेंगे?',
          hinglish: 'Namaste! Aapki delivery attempt fail ho gayi thi. Aap kaise proceed karna chahenge?',
          ta: 'வணக்கம்! உங்கள் டெலிவரி முயற்சி தோல்வியடைந்தது. நீங்கள் எதை விரும்புகிறீர்கள்?',
        };
        // Even if LLM mistakenly tags "en" on reply, explicit shipment language MUST be preserved!
        return { data: { language: 'en', reply: replyByLang[lang] || replyByLang.en }, usage: { promptTokens: 10, outputTokens: 10 } };
      },
    };

    try {
      const client = new TmsClient({ config: { baseUrl, apiKey: 'test-key', maxRetries: 0 }, logger: silentLogger });
      const poller = new NdrPollingService({ tmsClient: client, log: silentLogger });
      const shipSvc = new ShipmentService({ tmsClient: client });
      const agent = new NdrConversationAgent({ llmClient: stubLlm, log: silentLogger });
      const voiceSvc = new VoiceCallService({ log: silentLogger });

      await poller.syncNdrEvents({ status: 'open' });

      for (const [awb, expected] of [
        ['LANG-EN', 'en'],
        ['LANG-HI', 'hi'],
        ['LANG-HINGLISH', 'hinglish'],
        ['LANG-TA', 'ta'],
      ]) {
        const { conversation } = await startConversationWithService({
          awb,
          shipmentService: shipSvc,
          ndrAgent: agent,
        });

        assert.equal(conversation.language, expected, `Conversation language mismatch for ${awb}`);
        assert.equal(conversation.messages[0].language, expected);

        // Verify Shipment preserved preferredLanguage and customer metadata after getShipment()
        const refreshedShip = await Shipment.findOne({ awb }).lean();
        assert.equal(refreshedShip.preferredLanguage, expected);
        assert.equal(refreshedShip.rawSnapshot.customer.preferred_language, expected);
        assert.equal(refreshedShip.rawSnapshot.reason_code, samples[awb].reason_code);

        // Verify MockVoiceProvider inherits exact language and native scripts
        const call = await voiceSvc.initiateMockCall({
          conversationId: conversation._id,
          scenario: 'confirm_delivery',
        });
        assert.equal(call.language, expected);
        if (expected === 'hi') assert.match(call.transcript[0].text, DEVANAGARI_RE);
        if (expected === 'ta') assert.match(call.transcript[0].text, TAMIL_RE);
      }

      assert.deepEqual(seenRequestedLangs, ['en', 'hi', 'hinglish', 'ta']);
    } finally {
      server.close();
    }
  });

  it('recovers original language from ndr_event_received if shipment snapshot was previously overwritten, and defaults missing language to en', async () => {
    const records = {
      'RECOVER-TA': {
        awb: 'RECOVER-TA',
        brand: 'Wakefit',
        reason_code: 'ADDRESS_ISSUE',
        attempted_at: '2026-12-23T06:10:00Z',
        cod_amount: 400,
        address: { line1: 'Road', city: 'Coimbatore', pincode: '641012' },
      },
      'MISSING-LANG': {
        awb: 'MISSING-LANG',
        brand: 'Plum',
        reason_code: 'CUSTOMER_NOT_REACHABLE',
        attempted_at: '2026-12-23T06:11:00Z',
        cod_amount: 300,
        address: { line1: 'Lane', city: 'Delhi', pincode: '110001' },
      },
    };
    const { server, baseUrl } = await makeMockTmsServer(records);
    const stubLlm = {
      async generateJson({ contents }) {
        const prompt = contents[0]?.parts?.[0]?.text || '';
        const m = prompt.match(/Language:\s*"([^"]+)"/);
        const lang = m ? m[1] : 'en';
        return { data: { language: lang, reply: lang === 'ta' ? 'வணக்கம்!' : 'Hello!' }, usage: { promptTokens: 5, outputTokens: 5 } };
      },
    };

    try {
      // Simulate a shipment whose rawSnapshot was previously overwritten (missing customer object)
      await Shipment.create({
        awb: 'RECOVER-TA',
        status: 'NDR',
        ndrStatus: 'open',
        rawSnapshot: { awb: 'RECOVER-TA', status: 'NDR' },
      });
      await ShipmentEvent.create({
        dedupeKey: 'ndr:RECOVER-TA-1',
        awb: 'RECOVER-TA',
        source: 'tms_ndr_poll',
        actor: 'tms',
        eventType: TIMELINE_EVENTS.NDR_EVENT_RECEIVED,
        rawPayload: {
          awb: 'RECOVER-TA',
          reason_code: 'ADDRESS_ISSUE',
          customer: { name: 'Meena', phone: '9000000000', preferred_language: 'ta' },
        },
      });

      const client = new TmsClient({ config: { baseUrl, apiKey: 'test', maxRetries: 0 }, logger: silentLogger });
      const shipSvc = new ShipmentService({ tmsClient: client });
      const agent = new NdrConversationAgent({ llmClient: stubLlm, log: silentLogger });

      const recovered = await startConversationWithService({ awb: 'RECOVER-TA', shipmentService: shipSvc, ndrAgent: agent });
      assert.equal(recovered.conversation.language, 'ta');
      assert.equal(recovered.conversation.reasonCode, 'ADDRESS_ISSUE');

      const fallback = await startConversationWithService({ awb: 'MISSING-LANG', shipmentService: shipSvc, ndrAgent: agent });
      assert.equal(fallback.conversation.language, 'en');
    } finally {
      server.close();
    }
  });
});
