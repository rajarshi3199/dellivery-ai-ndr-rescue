import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import pino from 'pino';

import { Shipment } from '../src/models/Shipment.js';
import { ShipmentEvent } from '../src/models/ShipmentEvent.js';
import { PollState } from '../src/models/PollState.js';
import { TmsClient } from '../src/integrations/tms/tmsClient.js';
import { TmsConflictError } from '../src/integrations/tms/tmsErrors.js';
import { NdrPollingService } from '../src/services/ndrPollingService.js';

const silentLogger = pino({ level: 'silent' });
const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_sync_opt_test';

function makeNdrRecord(idx, overrides = {}) {
  return {
    ndr_id: `NDR-${idx}`,
    awb: `SYNC-AWB-${String(idx).padStart(4, '0')}`,
    brand: 'Wakefit',
    reason_code: 'ADDRESS_ISSUE',
    attempt_no: 1,
    attempted_at: '2026-12-25T05:00:00Z',
    payment_mode: 'COD',
    cod_amount: 499,
    customer: { name: `Customer ${idx}`, phone: '9876543210', preferred_language: idx % 2 === 0 ? 'hi' : 'en' },
    address: { line1: 'Road', city: 'Lucknow', pincode: '226010' },
    ...overrides,
  };
}

function makeServer(pagesMap, { delayMs = 0 } = {}) {
  const requests = [];
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/v1/ndr') {
        const page = Number(url.searchParams.get('page') || 1);
        requests.push(page);
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        const payload = pagesMap[page] || { data: [], page, per_page: 50, total: 0, next_page: null };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(payload));
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}`, requests })
    );
  });
}

describe('TMS NDR Sync Optimization, Idempotency & Safety', () => {
  before(async () => {
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Shipment.init(), ShipmentEvent.init(), PollState.init()]);
  });

  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      Shipment.deleteMany({}),
      ShipmentEvent.deleteMany({}),
      PollState.deleteMany({}),
    ]);
  });

  it('bulk-persists pages accurately with mutually-exclusive counters, intra-page dedupe, and idempotent re-syncs', async () => {
    const page1Items = Array.from({ length: 48 }, (_, i) => makeNdrRecord(i + 1));
    // Add 1 duplicate AWB in same page + 1 record missing AWB
    page1Items.push(makeNdrRecord(1));
    page1Items.push({ ndr_id: 'NO-AWB', reason_code: 'ADDRESS_ISSUE' });
    const page2Items = Array.from({ length: 5 }, (_, i) => makeNdrRecord(i + 49));
    const total = page1Items.length + page2Items.length;

    const mock = await makeServer({
      1: { data: page1Items, page: 1, per_page: 50, total, next_page: 2 },
      2: { data: page2Items, page: 2, per_page: 50, total, next_page: null },
    });

    try {
      const client = new TmsClient({ config: { baseUrl: mock.baseUrl, apiKey: 'test', maxRetries: 0 }, logger: silentLogger });
      const poller = new NdrPollingService({ tmsClient: client, log: silentLogger });

      // First sync
      const run1 = await poller.syncNdrEvents({ status: 'open' });
      const p1 = run1.progress;
      assert.equal(p1.status, 'completed');
      assert.equal(p1.currentPage, 2);
      assert.equal(p1.totalPages, 2);
      assert.equal(p1.fetched, 55);
      assert.equal(p1.inserted, 53);
      assert.equal(p1.updated, 0);
      assert.equal(p1.skipped, 1); // intra-page duplicate AWB-0001
      assert.equal(p1.failed, 1); // record missing AWB
      assert.equal(p1.inserted + p1.updated + p1.skipped + p1.failed, p1.fetched);
      assert.equal(p1.remaining, 0);
      assert.equal(await Shipment.countDocuments({}), 53);

      // Second sync (identical records) -> idempotent: 0 inserted, 0 updated, 54 skipped, 1 failed
      const run2 = await poller.syncNdrEvents({ status: 'open' });
      const p2 = run2.progress;
      assert.equal(p2.inserted, 0);
      assert.equal(p2.updated, 0);
      assert.equal(p2.skipped, 54);
      assert.equal(p2.failed, 1);
      assert.equal(p2.inserted + p2.updated + p2.skipped + p2.failed, p2.fetched);
      assert.equal(await Shipment.countDocuments({}), 53);

      // Third sync: mutate 1 ndr_id and 1 preferred_language -> updated === 2
      page2Items[0] = makeNdrRecord(49, { ndr_id: 'NDR-49-NEW' });
      page2Items[1] = makeNdrRecord(50, {
        customer: { name: 'Customer 50', phone: '9876543210', preferred_language: 'ta' },
      });
      const run3 = await poller.syncNdrEvents({ status: 'open' });
      assert.equal(run3.progress.inserted, 0);
      assert.equal(run3.progress.updated, 2);
      assert.equal(run3.progress.skipped, 52);
      assert.equal(run3.progress.failed, 1);
      assert.equal(await Shipment.countDocuments({}), 53);
    } finally {
      mock.server.close();
    }
  });

  it('prevents duplicate concurrent syncs (background and direct) and recovers stale interrupted PollState', async () => {
    const mock = await makeServer(
      {
        1: { data: [makeNdrRecord(1)], page: 1, per_page: 50, total: 51, next_page: 2 },
        2: { data: [makeNdrRecord(2)], page: 2, per_page: 50, total: 51, next_page: null },
      },
      { delayMs: 80 }
    );

    try {
      const client = new TmsClient({ config: { baseUrl: mock.baseUrl, apiKey: 'test', maxRetries: 0 }, logger: silentLogger });
      const poller = new NdrPollingService({ tmsClient: client, log: silentLogger });

      const first = await poller.startBackgroundSync({ status: 'open' });
      assert.equal(first.accepted, true);
      assert.equal(first.alreadyRunning, false);

      const second = await poller.startBackgroundSync({ status: 'open' });
      assert.equal(second.accepted, true);
      assert.equal(second.alreadyRunning, true);

      await assert.rejects(
        () => poller.syncNdrEvents({ status: 'open' }),
        (err) => err instanceof TmsConflictError && err.statusCode === 409
      );

      // Wait for active background job to finish cleanly
      await new Promise((r) => setTimeout(r, 300));
      const done = await poller.getSyncStatus('open');
      assert.equal(done.running, false);
      assert.equal(done.status, 'completed');
      assert.equal(done.staleInterrupted, false);
      assert.deepEqual(mock.requests, [1, 2]);

      // Simulate stale 'running' state left behind by a Render restart/sleep
      await PollState.findOneAndUpdate(
        { key: 'ndr:open' },
        { $set: { status: 'running', currentPage: 1, lastSuccessfulPage: 1, totalPages: 2, totalRemote: 51 } }
      );
      const stale = await poller.getSyncStatus('open');
      assert.equal(stale.running, false);
      assert.equal(stale.status, 'failed');
      assert.equal(stale.staleInterrupted, true);

      // Resuming starts cleanly at page 2 (does NOT re-fetch page 1)
      mock.requests.length = 0;
      const resumed = await poller.syncNdrEvents({ status: 'open', resume: true });
      assert.equal(resumed.progress.status, 'completed');
      assert.deepEqual(mock.requests, [2]);
    } finally {
      mock.server.close();
    }
  });
});
