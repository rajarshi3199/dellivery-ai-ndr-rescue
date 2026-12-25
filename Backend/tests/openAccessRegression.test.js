import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import { Shipment } from '../src/models/Shipment.js';
import { Conversation } from '../src/models/Conversation.js';
import { ShipmentEvent } from '../src/models/ShipmentEvent.js';
import { BrandConfig } from '../src/models/BrandConfig.js';
import { VoiceCall } from '../src/models/VoiceCall.js';
import { TMSAction } from '../src/models/TMSAction.js';

function reqJson(baseUrl, reqPath, { method = 'GET', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      new URL(reqPath, baseUrl),
      {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data || '{}') });
          } catch {
            resolve({ status: res.statusCode, body: { raw: data } });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('Open-Access Regression: Unauthenticated Production Routes & All 7 Dashboard Tabs', () => {
  const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_open_access_test';
  let prevEnv;
  let server;
  let baseUrl;
  let seededConvId;

  before(async () => {
    prevEnv = {
      NODE_ENV: env.NODE_ENV,
      OPERATOR_API_KEY: env.OPERATOR_API_KEY,
      EVALUATOR_API_KEY: env.EVALUATOR_API_KEY,
    };
    // Even if keys remain configured in production env, open-access middleware lets requests through.
    env.NODE_ENV = 'production';
    env.OPERATOR_API_KEY = 'configured-op-key';
    env.EVALUATOR_API_KEY = 'configured-eval-key';

    await mongoose.connect(TEST_DB_URI);
    await mongoose.connection.dropDatabase();

    await Shipment.create({
      awb: 'OPEN-AWB-001',
      status: 'open',
      ndrStatus: 'open',
      preferredLanguage: 'en',
      optedOut: false,
      rawSnapshot: {
        awb: 'OPEN-AWB-001',
        brand: 'Wakefit',
        status: 'open',
        payment_mode: 'COD',
        cod_amount: 1999,
        reason_code: 'CUSTOMER_NOT_REACHABLE',
        customer: { name: 'Riya Test', preferred_language: 'en' },
        address: { city: 'Bengaluru', pincode: '560001' },
      },
    });
    const conv = await Conversation.create({
      awb: 'OPEN-AWB-001',
      language: 'en',
      status: 'active',
      lastOutboundAt: new Date(),
      messages: [{ role: 'agent', text: 'Hello, your delivery failed.', maskedText: 'Hello, your delivery failed.' }],
    });
    seededConvId = String(conv._id);

    await ShipmentEvent.create({
      dedupeKey: 'open-ev-1',
      awb: 'OPEN-AWB-001',
      source: 'tms_ndr_poll',
      actor: 'tms',
      eventType: 'ndr_event_received',
      status: 'recorded',
    });

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    env.NODE_ENV = prevEnv.NODE_ENV;
    env.OPERATOR_API_KEY = prevEnv.OPERATOR_API_KEY;
    env.EVALUATOR_API_KEY = prevEnv.EVALUATOR_API_KEY;
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await new Promise((resolve) => server.close(resolve));
  });

  it('serves all 7 dashboard tabs read endpoints directly without any API key', async () => {
    const endpoints = [
      '/api/health',
      '/api/tms/health',
      '/api/auth/session',
      '/api/metrics/overview',
      '/api/metrics/failure-reasons',
      '/api/metrics/languages',
      '/api/metrics/daily-trends',
      '/api/metrics/evaluation-summary',
      '/api/tms/sync/status?status=open',
      '/api/tms/actions',
      '/api/shipments',
      '/api/shipments/OPEN-AWB-001',
      '/api/shipments/OPEN-AWB-001/timeline',
      '/api/conversations',
      `/api/conversations/${seededConvId}`,
      `/api/conversations/${seededConvId}/messages`,
      '/api/voice-calls/stats',
      '/api/voice-calls',
      '/api/voice-calls/called-conversations',
      '/api/brands',
    ];
    for (const ep of endpoints) {
      const res = await reqJson(baseUrl, ep);
      assert.equal(res.status, 200, `Expected 200 for unauthenticated ${ep}, got ${res.status}`);
    }
  });

  it('permits MongoDB read/write workflows (brands, takeover, operator reply, resume, mock voice) without any API key', async () => {
    // Brand create + update persisted in MongoDB
    const createBrand = await reqJson(baseUrl, '/api/brands', {
      method: 'POST',
      body: {
        brandName: 'Open Test Brand',
        defaultLanguage: 'hi',
        reminderDelayMinutes: 20,
        escalationDelayMinutes: 45,
      },
    });
    assert.equal(createBrand.status, 201);
    assert.ok(await BrandConfig.findOne({ brandKey: 'open-test-brand' }).lean());

    const updateBrand = await reqJson(baseUrl, '/api/brands/open-test-brand', {
      method: 'PUT',
      body: {
        brandName: 'Open Test Brand Updated',
        defaultLanguage: 'ta',
        reminderDelayMinutes: 25,
        escalationDelayMinutes: 50,
      },
    });
    assert.equal(updateBrand.status, 200);
    assert.equal(updateBrand.body.data.defaultLanguage, 'ta');

    // Conversation takeover -> operator reply -> resume
    const take = await reqJson(baseUrl, `/api/conversations/${seededConvId}/takeover`, {
      method: 'POST',
      body: { reason: 'Open access verification' },
    });
    assert.equal(take.status, 200);

    const reply = await reqJson(baseUrl, `/api/conversations/${seededConvId}/operator-reply`, {
      method: 'POST',
      body: { text: 'We will assist you shortly.' },
    });
    assert.equal(reply.status, 201);

    const resume = await reqJson(baseUrl, `/api/conversations/${seededConvId}/resume`, {
      method: 'POST',
    });
    assert.equal(resume.status, 200);

    // Mock voice call persisted in MongoDB
    const voice = await reqJson(baseUrl, '/api/voice-calls/mock', {
      method: 'POST',
      body: { conversationId: seededConvId, scenario: 'confirm_delivery' },
    });
    assert.equal(voice.status, 201);
    assert.equal(voice.body.isMock, true);
    assert.equal(await VoiceCall.countDocuments(), 1);

    // Confirm shipment timeline reflects actions
    const tl = await reqJson(baseUrl, '/api/shipments/OPEN-AWB-001/timeline');
    assert.equal(tl.status, 200);
    const types = tl.body.events.map((e) => e.eventType);
    assert.ok(types.includes('human_takeover'));
    assert.ok(types.includes('conversation_resumed'));
  });
});
