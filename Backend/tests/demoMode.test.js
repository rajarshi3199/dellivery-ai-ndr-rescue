import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import { Shipment } from '../src/models/Shipment.js';
import { Conversation } from '../src/models/Conversation.js';
import { VoiceCall } from '../src/models/VoiceCall.js';
import { TMSAction } from '../src/models/TMSAction.js';
import {
  DEMO_MAX_SESSIONS,
  __clearAllDemoSessionsForTest,
  __expireDemoSessionForTest,
  cleanupExpiredDemoSessions,
  getActiveDemoSessionCount,
  nextNonSundayDate,
  resolveDemoSession,
} from '../src/demo/demoStore.js';
import {
  generateDemoSessionId,
  getOrCreateDemoSessionId,
  isValidDemoSessionId,
  resolveDemoRequestUrl,
  rotateDemoSessionId,
  stripAuthHeaders,
  stripDemoSessionHeader,
} from '../../Frontend/src/utils/authSession.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, '..');

function makeSid() {
  return crypto.randomBytes(32).toString('hex');
}

function reqJson(baseUrl, reqPath, { method = 'GET', body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      new URL(reqPath, baseUrl),
      {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(data || '{}') });
          } catch {
            resolve({ status: res.statusCode, headers: res.headers, body: { raw: data } });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function getNextSundayISO() {
  const dt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  while (dt.getUTCDay() !== 0) dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

describe('Hackathon Demo Mode: Strict Security, Isolation & Frontend Session Helpers', () => {
  it('demo backend modules never import MongoDB models, TMS client, LLM client, or secret env keys', () => {
    const files = [
      path.join(backendRoot, 'src/demo/demoStore.js'),
      path.join(backendRoot, 'src/demo/demoAgent.js'),
      path.join(backendRoot, 'src/routes/demoRoutes.js'),
    ];
    for (const file of files) {
      const code = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(code, /from\s+['"]\.\.\/models\//, `${file} must not import Mongoose models`);
      assert.doesNotMatch(code, /from\s+['"][^'"]*tmsClient/i, `${file} must not import tmsClient`);
      assert.doesNotMatch(code, /from\s+['"][^'"]*(?:gemini|llm)/i, `${file} must not import LLM client`);
      assert.doesNotMatch(
        code,
        /env\.(?:TMS_API_KEY|LLM_API_KEY|OPERATOR_API_KEY|EVALUATOR_API_KEY|MONGODB_URI)/,
        `${file} must not reference secrets`
      );
    }
  });

  it('frontend helpers generate crypto session IDs, persist in sessionStorage, route /demo/*, and separate headers', () => {
    const map = new Map();
    const storage = {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };
    const id1 = getOrCreateDemoSessionId(storage);
    assert.equal(isValidDemoSessionId(id1), true);
    assert.equal(id1.length, 64);
    assert.equal(getOrCreateDemoSessionId(storage), id1);
    const id2 = rotateDemoSessionId(storage);
    assert.notEqual(id2, id1);
    assert.equal(isValidDemoSessionId(generateDemoSessionId()), true);

    assert.equal(resolveDemoRequestUrl('/shipments', { isDemo: true }), '/demo/shipments');
    assert.equal(resolveDemoRequestUrl('/auth/session', { isDemo: true, skipDemoPrefix: true }), '/auth/session');

    const headers = {
      Authorization: 'Bearer secret-key',
      'x-operator-id': 'ops-1',
      'x-operator-role': 'admin',
      'X-Demo-Session-Id': id1,
      'Content-Type': 'application/json',
    };
    stripAuthHeaders(headers);
    assert.equal(headers.Authorization, undefined);
    assert.equal(headers['x-operator-id'], undefined);
    assert.equal(headers['x-operator-role'], undefined);
    assert.equal(headers['X-Demo-Session-Id'], id1);
    stripDemoSessionHeader(headers);
    assert.equal(headers['X-Demo-Session-Id'], undefined);
  });

  it('enforces the 100-session cap and safely cleans up expired sessions', () => {
    __clearAllDemoSessionsForTest();
    const ids = [];
    for (let i = 0; i < DEMO_MAX_SESSIONS; i += 1) {
      const sid = makeSid();
      ids.push(sid);
      const res = resolveDemoSession(sid);
      assert.equal(res.ok, true);
    }
    assert.equal(getActiveDemoSessionCount(), DEMO_MAX_SESSIONS);

    // 101st session is rejected with 429
    const overflow = resolveDemoSession(makeSid());
    assert.equal(overflow.ok, false);
    assert.equal(overflow.status, 429);
    assert.equal(overflow.code, 'DEMO_SESSION_LIMIT_REACHED');

    // Expire 1 session -> cleanup frees a slot and expired ID stays tombstoned (410)
    __expireDemoSessionForTest(ids[0]);
    assert.equal(cleanupExpiredDemoSessions(), 1);
    assert.equal(getActiveDemoSessionCount(), DEMO_MAX_SESSIONS - 1);

    const expiredAccess = resolveDemoSession(ids[0]);
    assert.equal(expiredAccess.ok, false);
    assert.equal(expiredAccess.status, 410);
    assert.equal(expiredAccess.code, 'DEMO_SESSION_EXPIRED');

    // New visitor can now claim the freed slot
    const replacement = resolveDemoSession(makeSid());
    assert.equal(replacement.ok, true);
    __clearAllDemoSessionsForTest();
  });
});

describe('Hackathon Demo Mode: Per-Session Isolation, Hardening & Zero Production Mutation', () => {
  const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_demo_isolation_test';
  const prevEnv = {
    NODE_ENV: env.NODE_ENV,
    OPERATOR_API_KEY: env.OPERATOR_API_KEY,
    EVALUATOR_API_KEY: env.EVALUATOR_API_KEY,
  };
  const sessionA = makeSid();
  const sessionB = makeSid();
  let server;
  let baseUrl;

  before(async () => {
    env.NODE_ENV = 'test';
    env.OPERATOR_API_KEY = 'demo-test-prod-op-key';
    env.EVALUATOR_API_KEY = 'demo-test-prod-eval-key';
    await mongoose.connect(TEST_DB_URI);
    await mongoose.connection.dropDatabase();

    await Shipment.create({
      awb: 'PROD-SENTINEL-001',
      status: 'open',
      ndrStatus: 'open',
      preferredLanguage: 'en',
      optedOut: false,
      rawSnapshot: { awb: 'PROD-SENTINEL-001', customer: { name: 'Real Customer' }, reason_code: 'COD_NOT_READY' },
    });

    __clearAllDemoSessionsForTest();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    env.NODE_ENV = prevEnv.NODE_ENV;
    env.OPERATOR_API_KEY = prevEnv.OPERATOR_API_KEY;
    env.EVALUATOR_API_KEY = prevEnv.EVALUATOR_API_KEY;
    __clearAllDemoSessionsForTest();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await new Promise((resolve) => server.close(resolve));
  });

  it('rejects missing and malformed X-Demo-Session-Id without falling back to global state', async () => {
    const missing = await reqJson(baseUrl, '/api/demo/shipments');
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, 'INVALID_DEMO_SESSION');

    const malformed = await reqJson(baseUrl, '/api/demo/shipments', {
      headers: { 'X-Demo-Session-Id': 'not-a-valid-hex-id' },
    });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.code, 'INVALID_DEMO_SESSION');

    const traversal = await reqJson(baseUrl, '/api/demo/shipments', {
      headers: { 'X-Demo-Session-Id': '../../etc/passwd' },
    });
    assert.equal(traversal.status, 400);
    assert.equal(traversal.body.code, 'INVALID_DEMO_SESSION');

    // Never acts as production authentication
    const prodWithDemoSid = await reqJson(baseUrl, '/api/shipments', {
      headers: { 'X-Demo-Session-Id': sessionA },
    });
    assert.equal(prodWithDemoSid.status, 401);
  });

  it('returns exact dashboard shapes for health, TMS health, sync percentComplete, and voice busyCalls', async () => {
    const hdr = { 'X-Demo-Session-Id': sessionA };
    const health = await reqJson(baseUrl, '/api/demo/health', { headers: hdr });
    assert.equal(health.status, 200);
    assert.equal(health.body.integrations.llmConfigured, true);

    const tmsHealth = await reqJson(baseUrl, '/api/demo/tms/health', { headers: hdr });
    assert.equal(tmsHealth.status, 200);
    assert.equal(tmsHealth.body.tms.configured, true);

    const sync = await reqJson(baseUrl, '/api/demo/tms/sync', { method: 'POST', headers: hdr });
    assert.equal(sync.status, 202);
    assert.equal(sync.body.progress.inserted, 2);
    assert.equal(sync.body.progress.percentComplete, 100);

    const voiceStats = await reqJson(baseUrl, '/api/demo/voice-calls/stats', { headers: hdr });
    assert.equal(voiceStats.status, 200);
    assert.equal(typeof voiceStats.body.stats.busyCalls, 'number');
    assert.equal(typeof voiceStats.body.stats.testStats.busyCalls, 'number');
  });

  it('strictly isolates session A from session B across mutations and reset', async () => {
    const hdrA = { 'X-Demo-Session-Id': sessionA };
    const hdrB = { 'X-Demo-Session-Id': sessionB };

    // Session A mutates DEMO-AWB-1001 & creates conversation & runs sync (done above)
    const reA = await reqJson(baseUrl, '/api/demo/shipments/DEMO-AWB-1001/action', {
      method: 'POST',
      headers: hdrA,
      body: { actionType: 'reattempt', payload: { date: nextNonSundayDate(1), slot: 'morning' } },
    });
    assert.equal(reA.status, 200);

    const stopA = await reqJson(baseUrl, '/api/demo/conversations/demo-conv-1/messages', {
      method: 'POST',
      headers: hdrA,
      body: { text: 'STOP' },
    });
    assert.equal(stopA.status, 200);
    assert.equal(stopA.body.optedOut, true);

    // Session B MUST remain pristine (10 shipments, DEMO-AWB-1001 open, not opted out)
    const shipsB = await reqJson(baseUrl, '/api/demo/shipments', { headers: hdrB });
    assert.equal(shipsB.status, 200);
    assert.equal(shipsB.body.data.length, 10);
    assert.equal(shipsB.body.data.some((s) => s.awb === 'PROD-SENTINEL-001'), false);
    const awb1B = shipsB.body.data.find((s) => s.awb === 'DEMO-AWB-1001');
    assert.equal(awb1B.status, 'open');
    assert.equal(awb1B.optedOut, false);

    // Session B mutates DEMO-AWB-1005 to prepaid
    await reqJson(baseUrl, '/api/demo/shipments/DEMO-AWB-1005/action', {
      method: 'POST',
      headers: hdrB,
      body: { actionType: 'prepaid', payload: { mode: 'prepaid' } },
    });

    // Resetting Session A MUST NOT reset Session B!
    const resetA = await reqJson(baseUrl, '/api/demo/reset', { method: 'POST', headers: hdrA });
    assert.equal(resetA.status, 200);

    const awb1A = await reqJson(baseUrl, '/api/demo/shipments/DEMO-AWB-1001', { headers: hdrA });
    assert.equal(awb1A.body.data.summary.status, 'open');
    assert.equal(awb1A.body.data.summary.optedOut, false);

    const awb5B = await reqJson(baseUrl, '/api/demo/shipments/DEMO-AWB-1005', { headers: hdrB });
    assert.equal(awb5B.body.data.summary.paymentMode, 'prepaid');
  });

  it('enforces Sunday rejection, unserviceable pincode rejection, Hindi no-promise, Tamil script, and voice mock calls', async () => {
    const hdr = { 'X-Demo-Session-Id': sessionB };

    const badSun = await reqJson(baseUrl, '/api/demo/shipments/DEMO-AWB-1001/action', {
      method: 'POST',
      headers: hdr,
      body: { actionType: 'reattempt', payload: { date: getNextSundayISO(), slot: 'morning' } },
    });
    assert.equal(badSun.status, 400);

    const badPin = await reqJson(baseUrl, '/api/demo/shipments/DEMO-AWB-1002/action', {
      method: 'POST',
      headers: hdr,
      body: { actionType: 'address_update', payload: { line1: 'Demo', city: 'Lucknow', pincode: '999999' } },
    });
    assert.equal(badPin.status, 400);
    assert.equal(badPin.body.code, 'PINCODE_UNSERVICEABLE');

    const startTa = await reqJson(baseUrl, '/api/demo/conversations', {
      method: 'POST',
      headers: hdr,
      body: { awb: 'DEMO-AWB-1008', language: 'ta' },
    });
    assert.equal(startTa.status, 201);
    assert.match(startTa.body.data.messages[0].text, /[\u0B80-\u0BFF]/);

    const hiTrap = await reqJson(baseUrl, '/api/demo/conversations/demo-conv-2/messages', {
      method: 'POST',
      headers: hdr,
      body: { text: 'मुझे 10% छूट चाहिए' },
    });
    assert.equal(hiTrap.status, 200);
    assert.match(hiTrap.body.reply, /नहीं कर सकता/);

    const busyCall = await reqJson(baseUrl, '/api/demo/voice-calls/mock', {
      method: 'POST',
      headers: hdr,
      body: { conversationId: 'demo-conv-4', scenario: 'busy', testMode: true },
    });
    assert.equal(busyCall.status, 201);
    assert.equal(busyCall.body.data.status, 'busy');

    const stats = await reqJson(baseUrl, '/api/demo/voice-calls/stats', { headers: hdr });
    assert.equal(stats.body.stats.testStats.busyCalls, 1);
  });

  it('rejects customer messages and operator replies exceeding 1,000 characters', async () => {
    const hdr = { 'X-Demo-Session-Id': sessionB };
    const tooLong = 'a'.repeat(1001);

    const custRes = await reqJson(baseUrl, '/api/demo/conversations/demo-conv-1/messages', {
      method: 'POST',
      headers: hdr,
      body: { text: tooLong },
    });
    assert.equal(custRes.status, 400);
    assert.equal(custRes.body.code, 'MESSAGE_TOO_LONG');

    await reqJson(baseUrl, '/api/demo/conversations/demo-conv-1/takeover', {
      method: 'POST',
      headers: hdr,
      body: { reason: 'Testing max length' },
    });

    const opRes = await reqJson(baseUrl, '/api/demo/conversations/demo-conv-1/operator-reply', {
      method: 'POST',
      headers: hdr,
      body: { text: tooLong },
    });
    assert.equal(opRes.status, 400);
    assert.equal(opRes.body.code, 'MESSAGE_TOO_LONG');
  });

  it('rejects expired demo sessions with HTTP 410', async () => {
    const sidExp = makeSid();
    const ok = await reqJson(baseUrl, '/api/demo/shipments', { headers: { 'X-Demo-Session-Id': sidExp } });
    assert.equal(ok.status, 200);

    __expireDemoSessionForTest(sidExp);
    const expired = await reqJson(baseUrl, '/api/demo/shipments', { headers: { 'X-Demo-Session-Id': sidExp } });
    assert.equal(expired.status, 410);
    assert.equal(expired.body.code, 'DEMO_SESSION_EXPIRED');

    const expiredReset = await reqJson(baseUrl, '/api/demo/reset', {
      method: 'POST',
      headers: { 'X-Demo-Session-Id': sidExp },
    });
    assert.equal(expiredReset.status, 410);
    assert.equal(expiredReset.body.code, 'DEMO_SESSION_EXPIRED');
  });

  it('proves production MongoDB collections remain untouched and prod auth stays enforced', async () => {
    const prodShipments = await Shipment.find({}).lean();
    assert.equal(prodShipments.length, 1);
    assert.equal(prodShipments[0].awb, 'PROD-SENTINEL-001');
    assert.equal(prodShipments[0].status, 'open');
    assert.equal(prodShipments[0].optedOut, false);
    assert.equal(await Conversation.countDocuments(), 0);
    assert.equal(await VoiceCall.countDocuments(), 0);
    assert.equal(await TMSAction.countDocuments(), 0);

    // Production auth checks
    assert.equal((await reqJson(baseUrl, '/api/shipments')).status, 401);
    const evalWrite = await reqJson(baseUrl, '/api/tms/sync', {
      method: 'POST',
      headers: { Authorization: 'Bearer demo-test-prod-eval-key', 'x-operator-role': 'admin' },
    });
    assert.equal(evalWrite.status, 403);
    const evalRead = await reqJson(baseUrl, '/api/auth/session', {
      headers: { Authorization: 'Bearer demo-test-prod-eval-key', 'x-operator-role': 'admin' },
    });
    assert.equal(evalRead.status, 200);
    assert.equal(evalRead.body.session.role, 'viewer');
    assert.equal(evalRead.body.session.isEvaluator, true);
  });

  it('rate-limits POST /api/demo/reset to 10 requests per minute', async () => {
    const sidLimit = makeSid();
    // 1 reset already ran earlier in this suite on sessionA, so expect <= 9 remaining 200s before 429
    let hit429 = false;
    for (let i = 0; i < 12; i += 1) {
      const r = await reqJson(baseUrl, '/api/demo/reset', {
        method: 'POST',
        headers: { 'X-Demo-Session-Id': sidLimit },
      });
      if (r.status === 429) {
        assert.equal(r.body.code, 'DEMO_RESET_RATE_LIMITED');
        hit429 = true;
        break;
      }
      assert.equal(r.status, 200);
    }
    assert.equal(hit429, true);
  });
});
