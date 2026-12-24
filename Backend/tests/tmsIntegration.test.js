import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import pino from 'pino';

import { TmsClient } from '../src/integrations/tms/tmsClient.js';
import { TmsRateLimiter } from '../src/integrations/tms/tmsRateLimiter.js';
import {
  TmsAmbiguousWriteError,
  TmsAuthError,
  TmsConfigError,
  TmsConflictError,
  TmsResponseSchemaError,
  TmsValidationError,
  parseRetryAfterMs,
} from '../src/integrations/tms/tmsErrors.js';
import { NdrPollingService } from '../src/services/ndrPollingService.js';
import { ShipmentService } from '../src/services/shipmentService.js';
import { TmsActionService } from '../src/services/tmsActionService.js';
import { Shipment } from '../src/models/Shipment.js';
import { TMSAction } from '../src/models/TMSAction.js';
import { ShipmentEvent } from '../src/models/ShipmentEvent.js';
import { PollState } from '../src/models/PollState.js';
import { validateReattemptSchedule } from '../src/utils/scheduling.js';
import { maskPii } from '../src/utils/piiMask.js';
import app from '../src/app.js';

const silentLogger = pino({ level: 'silent' });
const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_m2_test';

function createMockTmsServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body = null;
      if (rawBody) {
        try {
          body = JSON.parse(rawBody);
        } catch {
          body = rawBody;
        }
      }
      const url = new URL(req.url, 'http://127.0.0.1');
      await handler({ req, res, url, body, headers: req.headers });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

describe('Unit: Scheduling, PII Masking, Retry-After, Rate Limiter', () => {
  it('validates IST scheduling window (today through +3 days, excluding Sundays)', () => {
    // 2026-12-21 is Monday (UTC noon = 17:30 IST Monday)
    const monday = new Date('2026-12-21T12:00:00Z');
    assert.equal(validateReattemptSchedule({ date: '2026-12-21', slot: 'morning' }, monday).valid, true);
    assert.equal(validateReattemptSchedule({ date: '2026-12-24', slot: 'evening' }, monday).valid, true);
    assert.equal(validateReattemptSchedule({ date: '2026-12-25', slot: 'morning' }, monday).valid, false);
    assert.equal(validateReattemptSchedule({ date: '2026-12-20', slot: 'morning' }, monday).valid, false);
    assert.equal(validateReattemptSchedule({ date: '2026-12-21', slot: 'midnight' }, monday).valid, false);

    // 2026-12-25 is Friday -> +2 days is Sunday 2026-12-27 (must be rejected)
    const friday = new Date('2026-12-25T10:00:00Z');
    const sundayCheck = validateReattemptSchedule({ date: '2026-12-27', slot: 'afternoon' }, friday);
    assert.equal(sundayCheck.valid, false);
    assert.match(sundayCheck.errors.join(' '), /Sunday/i);

    // IST boundary check: 2026-12-21T20:00:00Z is 2026-12-22 01:30 IST
    const istNextDay = new Date('2026-12-21T20:00:00Z');
    assert.equal(validateReattemptSchedule({ date: '2026-12-21', slot: 'morning' }, istNextDay).valid, false);
    assert.equal(validateReattemptSchedule({ date: '2026-12-22', slot: 'morning' }, istNextDay).valid, true);
  });

  it('masks customer PII fields safely for logs', () => {
    const masked = maskPii({
      awb: 'AWB123456',
      customer_name: 'Aarav Sharma',
      phone: '+919876543210',
      email: 'aarav@example.com',
      address: { line1: '42 MG Road', landmark: 'Near Metro', city: 'Bengaluru', pincode: '560001' },
    });
    assert.equal(masked.awb, 'AWB123456');
    assert.notEqual(masked.customer_name, 'Aarav Sharma');
    assert.match(masked.phone, /3210$/);
    assert.doesNotMatch(masked.phone, /987654/);
    assert.equal(masked.address.city, 'Bengaluru');
    assert.notEqual(masked.address.line1, '42 MG Road');
  });

  it('parses Retry-After seconds and HTTP-date headers', () => {
    assert.equal(parseRetryAfterMs('3'), 3000);
    assert.equal(parseRetryAfterMs('0'), 0);
    const future = new Date(Date.now() + 5000).toUTCString();
    const parsed = parseRetryAfterMs(future);
    assert.ok(parsed >= 3000 && parsed <= 6000);
  });

  it('enforces max 30 requests per minute sliding window', async () => {
    let fakeNow = 1_000_000;
    const sleeps = [];
    const limiter = new TmsRateLimiter({
      maxRequestsPerMinute: 30,
      windowMs: 60_000,
      clock: () => fakeNow,
      sleepFn: async (ms) => {
        sleeps.push(ms);
        fakeNow += ms;
      },
    });

    for (let i = 0; i < 31; i += 1) {
      await limiter.acquire();
    }

    assert.equal(sleeps.length, 1);
    assert.equal(sleeps[0], 60_000);
  });

  it('fails clearly when TMS_API_KEY is missing', async () => {
    const client = new TmsClient({
      config: { baseUrl: 'http://127.0.0.1:9', apiKey: '' },
      logger: silentLogger,
    });
    await assert.rejects(() => client.listNdr(), TmsConfigError);
  });
});

describe('Integration: Local Mock TMS + Real MongoDB', () => {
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
    ]);
  });

  it('sends Bearer auth, handles 429 Retry-After and transient 5xx retries', async () => {
    const receivedAuth = [];
    let calls = 0;
    const sleeps = [];

    const { server, baseUrl } = await createMockTmsServer(({ res, headers }) => {
      receivedAuth.push(headers.authorization);
      calls += 1;
      if (calls === 1) return sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '2' });
      if (calls === 2) return sendJson(res, 500, { error: 'boom' });
      return sendJson(res, 200, { items: [], has_more: false });
    });

    try {
      let fakeNow = 1_000_000;
      const rateLimiter = new TmsRateLimiter({
        maxRequestsPerMinute: 30,
        clock: () => fakeNow,
        sleepFn: async (ms) => {
          sleeps.push({ source: 'limiter', ms });
          fakeNow += ms;
        },
      });
      const client = new TmsClient({
        config: { baseUrl, apiKey: 'test-key-123', maxRetries: 3, timeoutMs: 2000 },
        rateLimiter,
        logger: silentLogger,
        baseDelayMs: 50,
        maxDelayMs: 200,
        randomFn: () => 0.5,
        sleepFn: async (ms) => {
          sleeps.push({ source: 'retry', ms });
          fakeNow += ms;
        },
      });

      const res = await client.listNdr({ status: 'open', page: 1, perPage: 50 });
      assert.equal(res.status, 200);
      assert.equal(calls, 3);
      assert.deepEqual(receivedAuth, ['Bearer test-key-123', 'Bearer test-key-123', 'Bearer test-key-123']);
      const retrySleeps = sleeps.filter((s) => s.source === 'retry').map((s) => s.ms);
      assert.equal(retrySleeps[0], 2000);
      assert.equal(retrySleeps[1], 75);
    } finally {
      server.close();
    }
  });

  it('classifies HTTP 401 as non-retryable TmsAuthError', async () => {
    let calls = 0;
    const { server, baseUrl } = await createMockTmsServer(({ res }) => {
      calls += 1;
      sendJson(res, 401, { error: 'invalid_token' });
    });

    try {
      const client = new TmsClient({
        config: { baseUrl, apiKey: 'bad-key', maxRetries: 3 },
        logger: silentLogger,
        sleepFn: async () => {},
      });
      await assert.rejects(() => client.listNdr(), TmsAuthError);
      assert.equal(calls, 1);
    } finally {
      server.close();
    }
  });

  it('paginates GET /v1/ndr (per_page=50), deduplicates, and checkpoints across failure', async () => {
    let failPage2Once = true;
    const pageCalls = [];

    const makePage = (start, count) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `NDR-${start + idx}`,
        awb: `AWB-${start + idx}`,
        status: 'open',
      }));

    const { server, baseUrl } = await createMockTmsServer(({ res, url }) => {
      const page = Number(url.searchParams.get('page'));
      const perPage = Number(url.searchParams.get('per_page'));
      pageCalls.push({ page, perPage });
      assert.equal(perPage, 50);

      if (page === 1) {
        return sendJson(res, 200, { items: makePage(1, 50), has_more: true });
      }
      if (page === 2 && failPage2Once) {
        failPage2Once = false;
        return sendJson(res, 500, { error: 'transient_outage' });
      }
      if (page === 2) {
        return sendJson(res, 200, { items: makePage(51, 5), has_more: false });
      }
      return sendJson(res, 200, { items: [], has_more: false });
    });

    try {
      const client = new TmsClient({
        config: { baseUrl, apiKey: 'test-key', maxRetries: 0 },
        logger: silentLogger,
      });
      const poller = new NdrPollingService({ tmsClient: client, log: silentLogger });

      // First run persists page 1 (50 records), fails on page 2
      await assert.rejects(() => poller.syncNdrEvents({ status: 'open' }));
      assert.equal(await Shipment.countDocuments({}), 50);
      const midState = await PollState.findOne({ key: 'ndr:open' }).lean();
      assert.equal(midState.status, 'failed');
      assert.equal(midState.lastSuccessfulPage, 1);

      // Resumed run starts at page 2 and persists remaining 5 records
      const run2 = await poller.syncNdrEvents({ status: 'open', resume: true });
      assert.equal(run2.stats.startingPage, 2);
      assert.equal(await Shipment.countDocuments({}), 55);
      assert.equal(await ShipmentEvent.countDocuments({}), 55);

      // Full re-poll deduplicates all 55 existing records with mutually exclusive counters
      const run3 = await poller.syncNdrEvents({ status: 'open', startPage: 1 });
      assert.equal(run3.stats.duplicatesSkipped, 55);
      assert.equal(run3.stats.recordsUpserted, 0);
      assert.equal(run3.stats.fetched, 55);
      assert.equal(run3.stats.inserted, 0);
      assert.equal(run3.stats.updated, 0);
      assert.equal(run3.stats.skipped, 55);
      assert.equal(run3.stats.failed, 0);
      assert.equal(
        run3.stats.inserted + run3.stats.updated + run3.stats.skipped + run3.stats.failed,
        run3.stats.fetched
      );
      assert.equal(run3.progress.status, 'completed');
      assert.equal(run3.progress.currentPage, 2);
      assert.equal(run3.progress.remaining, 0);

      // Next sync after completed status still starts cleanly at page 1
      const run4 = await poller.syncNdrEvents({ status: 'open', resume: true });
      assert.equal(run4.stats.startingPage, 1);
    } finally {
      server.close();
    }
  });

  it('validates pincode serviceability before address updates and fails closed on unclear schema', async () => {
    const calls = [];
    const { server, baseUrl } = await createMockTmsServer(({ res, url, body, headers }) => {
      calls.push({ method: url.pathname, body, idempotencyKey: headers['idempotency-key'] });
      if (url.pathname === '/v1/pincodes/560001') {
        return sendJson(res, 200, { serviceable: true });
      }
      if (url.pathname === '/v1/pincodes/999999') {
        return sendJson(res, 200, { serviceable: false });
      }
      if (url.pathname === '/v1/pincodes/111111') {
        return sendJson(res, 200, { unknown_field: 'yes' });
      }
      if (url.pathname === '/v1/shipments/AWB1/address') {
        return sendJson(res, 200, { updated: true });
      }
      return sendJson(res, 404, { error: 'not_found' });
    });

    try {
      const client = new TmsClient({
        config: { baseUrl, apiKey: 'test-key', maxRetries: 0 },
        logger: silentLogger,
      });
      const service = new ShipmentService({ tmsClient: client });

      // Non-serviceable pincode blocks address write
      await assert.rejects(
        () => service.updateAddress('AWB1', { line1: 'Road 1', landmark: '', city: 'Nowhere', pincode: '999999' }),
        TmsValidationError
      );
      assert.equal(calls.filter((c) => c.method.endsWith('/address')).length, 0);

      // Unclear schema fails closed instead of guessing
      await assert.rejects(() => service.validatePincode('111111'), TmsResponseSchemaError);

      // Serviceable pincode allows address write with Idempotency-Key
      const ok = await service.updateAddress('AWB1', {
        line1: '42 MG Road',
        landmark: 'Metro Gate 2',
        city: 'Bengaluru',
        pincode: '560001',
      });
      assert.equal(ok.deduplicated, false);
      const addressCalls = calls.filter((c) => c.method === '/v1/shipments/AWB1/address');
      assert.equal(addressCalls.length, 1);
      assert.match(addressCalls[0].idempotencyKey, /^ndr-[a-f0-9]{32}$/);
    } finally {
      server.close();
    }
  });

  it('persists stable Idempotency-Key, prevents duplicate writes, reuses key on retry, and blocks concurrent reattempts', async () => {
    const keysSeen = [];
    let mode = 'fail_500';
    let releaseSlow = null;

    const { server, baseUrl } = await createMockTmsServer(async ({ res, url, headers }) => {
      if (url.pathname === '/v1/shipments/AWB9/reattempt') {
        keysSeen.push(headers['idempotency-key']);
        if (mode === 'fail_500') {
          return sendJson(res, 500, { error: 'server_error' });
        }
        if (mode === 'ok') {
          return sendJson(res, 200, { scheduled: true });
        }
        if (mode === 'drop') {
          reqSocketDestroy(res);
          return;
        }
        if (mode === 'slow') {
          await new Promise((r) => {
            releaseSlow = r;
          });
          return sendJson(res, 200, { scheduled: true });
        }
      }
      if (url.pathname === '/v1/shipments/AWB9') {
        return sendJson(res, 200, { awb: 'AWB9', status: 'reattempt_scheduled', timeline: [{ status: 'reattempt_scheduled' }] });
      }
      return sendJson(res, 404, { error: 'not_found' });
    });

    function reqSocketDestroy(res) {
      res.socket.destroy();
    }

    try {
      const client = new TmsClient({
        config: { baseUrl, apiKey: 'test-key', maxRetries: 0, timeoutMs: 2000 },
        logger: silentLogger,
      });
      const actionService = new TmsActionService({ tmsClient: client, log: silentLogger });
      const fixedNow = new Date('2026-12-21T10:00:00Z');
      const service = new ShipmentService({
        tmsClient: client,
        actionService,
        clock: () => fixedNow,
      });

      // 1. Explicit 500 saves action & key, fails without deleting key
      await assert.rejects(() =>
        service.scheduleReattempt('AWB9', { date: '2026-12-22', slot: 'morning', note: 'Call first' })
      );
      const savedAfterFail = await TMSAction.findOne({ awb: 'AWB9' }).lean();
      assert.equal(savedAfterFail.status, 'failed');

      // 2. Retry reuses EXACT same Idempotency-Key
      mode = 'ok';
      const retried = await service.scheduleReattempt('AWB9', {
        date: '2026-12-22',
        slot: 'morning',
        note: 'Call first',
      });
      assert.equal(retried.deduplicated, false);
      assert.equal(keysSeen[0], savedAfterFail.idempotencyKey);
      assert.equal(keysSeen[1], savedAfterFail.idempotencyKey);

      // 3. Repeating identical logical action returns deduplicated result without calling TMS
      const duplicate = await service.scheduleReattempt('AWB9', {
        date: '2026-12-22',
        slot: 'morning',
        note: 'Call first',
      });
      assert.equal(duplicate.deduplicated, true);
      assert.equal(keysSeen.length, 2);

      // 4. Dropped connection marks action ambiguous and blocks a different reschedule until reconciled
      mode = 'drop';
      await assert.rejects(
        () => service.scheduleReattempt('AWB9', { date: '2026-12-23', slot: 'afternoon', note: 'Second try' }),
        TmsAmbiguousWriteError
      );
      const amb = await TMSAction.findOne({ awb: 'AWB9', status: 'ambiguous' }).lean();
      assert.ok(amb);

      // Different payload on same AWB must be blocked by active reattempt lock
      mode = 'ok';
      await assert.rejects(
        () => service.scheduleReattempt('AWB9', { date: '2026-12-24', slot: 'evening', note: 'Third try' }),
        TmsConflictError
      );

      // Reconcile fetches shipment snapshot & timeline and releases lock when explicitly resolved
      const reconciled = await actionService.reconcileAmbiguousAction(amb._id, {
        markAs: 'reconciled',
        notes: 'Confirmed in shipment timeline',
      });
      assert.equal(reconciled.action.status, 'reconciled');
      assert.equal(reconciled.timelineCount, 1);

      // Now concurrent duplicate scheduling check with slow server
      mode = 'slow';
      const p1 = service.scheduleReattempt('AWB9', { date: '2026-12-24', slot: 'morning', note: 'Concurrent 1' });
      await new Promise((r) => setTimeout(r, 80));
      await assert.rejects(
        () => service.scheduleReattempt('AWB9', { date: '2026-12-24', slot: 'afternoon', note: 'Concurrent 2' }),
        TmsConflictError
      );
      releaseSlow();
      const res1 = await p1;
      assert.equal(res1.deduplicated, false);
    } finally {
      server.close();
    }
  });

  it('serves Express API routes for /api/tms/health and /api/shipments', async () => {
    await Shipment.create({
      awb: 'AWB-API-1',
      status: 'open',
      ndrStatus: 'open',
      lastSyncedAt: new Date(),
      rawSnapshot: { awb: 'AWB-API-1', status: 'open' },
      rawTimeline: [{ status: 'failed_attempt' }],
    });
    await ShipmentEvent.create({
      dedupeKey: 'evt-1',
      awb: 'AWB-API-1',
      source: 'tms_ndr_poll',
      eventType: 'ndr.polled',
      status: 'open',
      rawPayload: { awb: 'AWB-API-1' },
    });

    const apiServer = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => apiServer.once('listening', resolve));
    const { port } = apiServer.address();

    try {
      const h = await fetch(`http://127.0.0.1:${port}/api/tms/health`);
      assert.equal(h.status, 200);
      const hJson = await h.json();
      assert.equal(hJson.database.state, 'connected');
      assert.equal('apiKey' in hJson.tms, false);

      const list = await fetch(`http://127.0.0.1:${port}/api/shipments?status=open`);
      assert.equal(list.status, 200);
      const listJson = await list.json();
      assert.equal(listJson.data.length, 1);
      assert.equal(listJson.data[0].awb, 'AWB-API-1');

      const detail = await fetch(`http://127.0.0.1:${port}/api/shipments/AWB-API-1`);
      assert.equal(detail.status, 200);

      const timeline = await fetch(`http://127.0.0.1:${port}/api/shipments/AWB-API-1/timeline`);
      assert.equal(timeline.status, 200);
      const tlJson = await timeline.json();
      assert.equal(tlJson.tmsTimeline.length, 1);
      assert.equal(tlJson.events.length, 1);
    } finally {
      apiServer.close();
    }
  });
});
