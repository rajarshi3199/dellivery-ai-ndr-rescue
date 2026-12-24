import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';

import { Shipment } from '../src/models/Shipment.js';
import { Conversation } from '../src/models/Conversation.js';
import { TMSAction } from '../src/models/TMSAction.js';
import { ShipmentEvent } from '../src/models/ShipmentEvent.js';
import { BrandConfig } from '../src/models/BrandConfig.js';
import { TIMELINE_EVENTS, getShipmentTimelineEvents } from '../src/services/timelineService.js';
import { env } from '../src/config/env.js';
import app from '../src/app.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_m5_test';

describe('M5: Metrics, Shipment Filters, Operator Reply, Brand Config', () => {
  let server;
  let baseUrl;
  let prevKey;

  before(async () => {
    prevKey = env.OPERATOR_API_KEY;
    env.OPERATOR_API_KEY = 'm5-op-secret';
    await mongoose.connect(TEST_DB_URI, { serverSelectionTimeoutMS: 5000 });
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
      Shipment.deleteMany({}),
      Conversation.deleteMany({}),
      TMSAction.deleteMany({}),
      ShipmentEvent.deleteMany({}),
      BrandConfig.deleteMany({}),
    ]);
  });

  const authHeaders = (role = 'operator', id = 'ops-ananya') => ({
    Authorization: 'Bearer m5-op-secret',
    'x-operator-role': role,
    'x-operator-id': id,
    'Content-Type': 'application/json',
  });

  it('computes accurate overview metrics, excludes eval/test records by default, and returns distributions/trends', async () => {
    const t0 = new Date('2026-12-23T05:00:00.000Z');
    const t1 = new Date('2026-12-23T05:30:00.000Z'); // 30 min resolution

    await Shipment.insertMany([
      {
        awb: 'DLV-P1',
        status: 'REATTEMPT_SCHEDULED',
        ndrStatus: 'open',
        lastSyncedAt: t0,
        rawSnapshot: { reason_code: 'ADDRESS_ISSUE', payment_mode: 'COD', customer: { name: 'Kavya Sharma' } },
      },
      {
        awb: 'DLV-P2',
        status: 'NDR',
        ndrStatus: 'open',
        lastSyncedAt: t0,
        rawSnapshot: { reason_code: 'CUSTOMER_NOT_REACHABLE', payment_mode: 'COD', customer: { name: 'Rohan Das' } },
      },
      {
        awb: 'EVAL-IGNORED',
        status: 'NDR',
        ndrStatus: 'open',
        lastSyncedAt: t0,
        rawSnapshot: { reason_code: 'CUSTOMER_REFUSED', payment_mode: 'COD' },
      },
    ]);

    await Conversation.insertMany([
      {
        awb: 'DLV-P1',
        language: 'hinglish',
        status: 'resolved',
        reasonCode: 'ADDRESS_ISSUE',
        lastOutboundAt: t1,
        createdAt: t0,
        outcome: { action: 'reattempt', status: 'completed', tmsConfirmed: true, completedAt: t1 },
      },
      {
        awb: 'DLV-P2',
        language: 'hi',
        status: 'opted_out',
        reasonCode: 'CUSTOMER_NOT_REACHABLE',
        lastOutboundAt: t0,
        createdAt: t0,
        outcome: { action: 'opt_out', status: 'completed', tmsConfirmed: true, completedAt: t0 },
      },
      {
        awb: 'EVAL-IGNORED',
        language: 'ta',
        status: 'resolved',
        isEval: true,
        lastOutboundAt: t0,
        createdAt: t0,
        outcome: { action: 'prepaid', status: 'completed', tmsConfirmed: true, completedAt: t1 },
      },
    ]);

    await TMSAction.create({
      awb: 'DLV-P1',
      actionType: 'reattempt',
      logicalKey: 'lk-p1',
      idempotencyKey: 'ik-p1',
      status: 'succeeded',
    });

    await ShipmentEvent.create({
      dedupeKey: 'ev-ndr-p1',
      awb: 'DLV-P1',
      source: 'tms_ndr_poll',
      actor: 'tms',
      eventType: TIMELINE_EVENTS.NDR_EVENT_RECEIVED,
      occurredAt: t0,
    });

    const ov = await fetch(`${baseUrl}/api/metrics/overview`, { headers: authHeaders('viewer') });
    assert.equal(ov.status, 200);
    const { metrics } = await ov.json();
    assert.equal(metrics.totalNdrShipments, 2);
    assert.equal(metrics.customersContacted, 2);
    assert.equal(metrics.conversationsResolved, 1);
    assert.equal(metrics.reattemptsScheduled, 1);
    assert.equal(metrics.rescuedShipments, 1);
    assert.equal(metrics.rescuePercentage, 50);
    assert.equal(metrics.avgResolutionTimeMinutes, 30);
    assert.equal(metrics.optOuts, 1);

    const ovEval = await (
      await fetch(`${baseUrl}/api/metrics/overview?includeEval=true`, { headers: authHeaders('viewer') })
    ).json();
    assert.equal(ovEval.metrics.totalNdrShipments, 3);
    assert.equal(ovEval.metrics.rescuedShipments, 2);

    const fr = await (await fetch(`${baseUrl}/api/metrics/failure-reasons`, { headers: authHeaders('viewer') })).json();
    assert.equal(fr.data.length, 2);

    const lg = await (await fetch(`${baseUrl}/api/metrics/languages`, { headers: authHeaders('viewer') })).json();
    assert.equal(lg.data.length, 2);

    const tr = await (await fetch(`${baseUrl}/api/metrics/daily-trends?days=14`, { headers: authHeaders('viewer') })).json();
    assert.ok(tr.data.length >= 1);
    assert.equal(tr.data[0].ndrReceived, 1);
  });

  it('filters, searches, paginates shipments and masks customer PII', async () => {
    await Shipment.insertMany([
      {
        awb: 'DLV-SEARCH-1',
        status: 'NDR',
        ndrStatus: 'open',
        lastSyncedAt: new Date('2026-12-22T10:00:00Z'),
        rawSnapshot: {
          brand: 'Wakefit',
          reason_code: 'ADDRESS_ISSUE',
          payment_mode: 'COD',
          customer: { name: 'Priya Menon', phone: '9876543210', preferred_language: 'ta' },
          address: { city: 'Chennai', pincode: '600001' },
        },
      },
      {
        awb: 'DLV-OTHER-2',
        status: 'NDR',
        ndrStatus: 'open',
        lastSyncedAt: new Date('2026-12-20T10:00:00Z'),
        rawSnapshot: {
          brand: 'Plum',
          reason_code: 'COD_NOT_READY',
          payment_mode: 'COD',
          customer: { name: 'Amit Singh', phone: '9123456789', preferred_language: 'hi' },
          address: { city: 'Delhi', pincode: '110001' },
        },
      },
    ]);

    const res = await fetch(
      `${baseUrl}/api/shipments?search=SEARCH&failureReason=ADDRESS_ISSUE&language=ta&from=2026-12-21&to=2026-12-23`,
      { headers: authHeaders('viewer') }
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.data.length, 1);
    assert.equal(json.data[0].awb, 'DLV-SEARCH-1');
    assert.notEqual(json.data[0].customerNameMasked, 'Priya Menon');
    assert.equal('phone' in json.data[0], false);
  });

  it('enforces operator auth and takeover workflow for POST /api/conversations/:id/operator-reply', async () => {
    const conv = await Conversation.create({
      awb: 'DLV-OP-REPLY',
      language: 'en',
      status: 'active',
      messages: [{ role: 'agent', text: 'Opening outreach' }],
    });

    // Unauthorized -> 401
    assert.equal(
      (await fetch(`${baseUrl}/api/conversations/${conv._id}/operator-reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Hi' }),
      })).status,
      401
    );

    // Viewer -> 403
    assert.equal(
      (await fetch(`${baseUrl}/api/conversations/${conv._id}/operator-reply`, {
        method: 'POST',
        headers: authHeaders('viewer'),
        body: JSON.stringify({ text: 'Hi' }),
      })).status,
      403
    );

    // Before takeover -> 409
    assert.equal(
      (await fetch(`${baseUrl}/api/conversations/${conv._id}/operator-reply`, {
        method: 'POST',
        headers: authHeaders('operator'),
        body: JSON.stringify({ text: 'Hi' }),
      })).status,
      409
    );

    // Takeover -> 200
    assert.equal(
      (await fetch(`${baseUrl}/api/conversations/${conv._id}/takeover`, {
        method: 'POST',
        headers: authHeaders('operator', 'ops-rahul'),
        body: JSON.stringify({ reason: 'Escalated query' }),
      })).status,
      200
    );

    // Operator reply -> 201
    const replyRes = await fetch(`${baseUrl}/api/conversations/${conv._id}/operator-reply`, {
      method: 'POST',
      headers: authHeaders('operator', 'ops-rahul'),
      body: JSON.stringify({ text: 'Hello, I am Rahul from Dellivery ops helping with your delivery.' }),
    });
    assert.equal(replyRes.status, 201);
    const replyJson = await replyRes.json();
    assert.equal(replyJson.message.role, 'operator');
    assert.equal(replyJson.message.operatorId, 'ops-rahul');

    // Timeline records outbound operator message
    const events = await getShipmentTimelineEvents('DLV-OP-REPLY');
    assert.ok(events.some((e) => e.eventType === TIMELINE_EVENTS.OUTBOUND_MESSAGE_SENT && e.actor === 'operator'));

    // Opted-out conversation blocks operator reply -> 409
    const optedOut = await Conversation.create({ awb: 'DLV-OPTED', status: 'opted_out', language: 'en' });
    assert.equal(
      (await fetch(`${baseUrl}/api/conversations/${optedOut._id}/operator-reply`, {
        method: 'POST',
        headers: authHeaders('operator'),
        body: JSON.stringify({ text: 'Hello' }),
      })).status,
      409
    );
  });

  it('persists brand configuration and keeps no-promise guardrail locked true', async () => {
    const put = await fetch(`${baseUrl}/api/brands/wakefit`, {
      method: 'PUT',
      headers: authHeaders('admin', 'ops-admin'),
      body: JSON.stringify({
        brandName: 'Wakefit',
        defaultLanguage: 'hinglish',
        reminderDelayMinutes: 25,
        escalationDelayMinutes: 90,
        allowPrepaidSwitch: true,
        allowRtoConfirmation: true,
        noPromiseGuardrailEnabled: false,
      }),
    });
    assert.equal(put.status, 200);
    const putJson = await put.json();
    assert.equal(putJson.data.brandName, 'Wakefit');
    assert.equal(putJson.data.noPromiseGuardrailEnabled, true);

    const list = await (await fetch(`${baseUrl}/api/brands`, { headers: authHeaders('viewer') })).json();
    assert.equal(list.data.length, 1);
  });

  it('protects GET /api/tms/sync/status and POST /api/tms/sync with operator auth and returns progress fields', async () => {
    const unauthStatus = await fetch(`${baseUrl}/api/tms/sync/status?status=open`);
    assert.equal(unauthStatus.status, 401);

    const unauthSync = await fetch(`${baseUrl}/api/tms/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'open' }),
    });
    assert.equal(unauthSync.status, 401);

    const res = await fetch(`${baseUrl}/api/tms/sync/status?status=open`, {
      headers: authHeaders('viewer'),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.status, 'ok');
    assert.equal('fetched' in json.progress, true);
    assert.equal('inserted' in json.progress, true);
    assert.equal('updated' in json.progress, true);
    assert.equal('skipped' in json.progress, true);
    assert.equal('failed' in json.progress, true);
    assert.equal('remaining' in json.progress, true);
  });

  it('filters shipments accurately by Open, NDR, REATTEMPT_SCHEDULED, and RTO statuses', async () => {
    await Shipment.insertMany([
      {
        awb: 'DLV-OPEN-FALLBACK',
        status: null,
        ndrStatus: 'open',
        optedOut: false,
        preferredLanguage: 'hi',
        rawSnapshot: { reason_code: 'CUSTOMER_NOT_REACHABLE', payment_mode: 'COD' },
      },
      {
        awb: 'DLV-OPEN-EXPLICIT',
        status: 'OPEN',
        ndrStatus: 'open',
        optedOut: false,
        preferredLanguage: 'en',
        rawSnapshot: { status: 'OPEN', reason_code: 'ADDRESS_ISSUE', payment_mode: 'COD' },
      },
      {
        awb: 'DLV-OPEN-OPTED-OUT',
        status: null,
        ndrStatus: 'open',
        optedOut: true,
        preferredLanguage: 'en',
        rawSnapshot: { reason_code: 'CUSTOMER_NOT_REACHABLE', payment_mode: 'COD' },
      },
      {
        awb: 'DLV-CLOSED-NULL',
        status: null,
        ndrStatus: 'closed',
        optedOut: false,
        preferredLanguage: 'en',
        rawSnapshot: { reason_code: 'CUSTOMER_NOT_REACHABLE', payment_mode: 'COD' },
      },
      {
        awb: 'DLV-STATUS-NDR',
        status: 'NDR',
        ndrStatus: 'open',
        optedOut: false,
        preferredLanguage: 'ta',
        rawSnapshot: { status: 'NDR', reason_code: 'ADDRESS_ISSUE', payment_mode: 'COD' },
      },
      {
        awb: 'DLV-STATUS-REATTEMPT',
        status: 'REATTEMPT_SCHEDULED',
        ndrStatus: 'open',
        optedOut: false,
        preferredLanguage: 'hinglish',
        rawSnapshot: { status: 'REATTEMPT_SCHEDULED', reason_code: 'COD_NOT_READY', payment_mode: 'COD' },
      },
      {
        awb: 'DLV-STATUS-RTO',
        status: 'RTO',
        ndrStatus: 'closed',
        optedOut: false,
        preferredLanguage: 'en',
        rawSnapshot: { status: 'RTO', reason_code: 'CUSTOMER_REFUSED', payment_mode: 'COD' },
      },
      {
        awb: 'DLV-RAW-NDR',
        status: null,
        ndrStatus: 'open',
        optedOut: false,
        preferredLanguage: 'en',
        rawSnapshot: { status: 'NDR', reason_code: 'ADDRESS_ISSUE', payment_mode: 'COD' },
      },
    ]);

    const fetchAwbs = async (query) => {
      const res = await fetch(`${baseUrl}/api/shipments?${query}`, { headers: authHeaders('viewer') });
      assert.equal(res.status, 200);
      const json = await res.json();
      return json.data.map((row) => row.awb).sort();
    };

    assert.deepEqual(await fetchAwbs('shipmentStatus=open'), [
      'DLV-OPEN-EXPLICIT',
      'DLV-OPEN-FALLBACK',
    ]);
    assert.deepEqual(await fetchAwbs('shipmentStatus=OPEN'), [
      'DLV-OPEN-EXPLICIT',
      'DLV-OPEN-FALLBACK',
    ]);
    assert.deepEqual(await fetchAwbs('shipmentStatus=open&language=hi'), [
      'DLV-OPEN-FALLBACK',
    ]);
    assert.deepEqual(await fetchAwbs('shipmentStatus=NDR'), [
      'DLV-RAW-NDR',
      'DLV-STATUS-NDR',
    ]);
    assert.deepEqual(await fetchAwbs('shipmentStatus=REATTEMPT_SCHEDULED'), [
      'DLV-STATUS-REATTEMPT',
    ]);
    assert.deepEqual(await fetchAwbs('shipmentStatus=RTO'), [
      'DLV-STATUS-RTO',
    ]);
    assert.deepEqual(await fetchAwbs('status=open'), [
      'DLV-OPEN-EXPLICIT',
      'DLV-OPEN-FALLBACK',
      'DLV-OPEN-OPTED-OUT',
      'DLV-RAW-NDR',
      'DLV-STATUS-NDR',
      'DLV-STATUS-REATTEMPT',
    ]);
  });

  it('filters shipments consistently by effective language for all four languages and combined filters', async () => {
    const tOld = new Date('2026-12-20T10:00:00Z');
    const tNew = new Date('2026-12-22T10:00:00Z');

    await Shipment.insertMany([
      // No conversation cases
      {
        awb: 'DLV-NOCONV-EN',
        status: null,
        ndrStatus: 'open',
        preferredLanguage: 'en',
        rawSnapshot: { reason_code: 'ADDRESS_ISSUE', payment_mode: 'COD', customer: { preferred_language: 'en' } },
      },
      {
        awb: 'DLV-NOCONV-HI',
        status: null,
        ndrStatus: 'open',
        preferredLanguage: 'hi',
        rawSnapshot: { reason_code: 'COD_NOT_READY', payment_mode: 'COD', customer: { preferred_language: 'hi' } },
      },
      {
        awb: 'DLV-NOCONV-HINGLISH',
        status: null,
        ndrStatus: 'open',
        preferredLanguage: 'hinglish',
        rawSnapshot: { reason_code: 'CUSTOMER_NOT_REACHABLE', payment_mode: 'COD', customer: { preferred_language: 'hinglish' } },
      },
      {
        awb: 'DLV-NOCONV-TA-RAWONLY',
        status: null,
        ndrStatus: 'open',
        preferredLanguage: null,
        rawSnapshot: { reason_code: 'ADDRESS_ISSUE', payment_mode: 'PREPAID', customer: { preferred_language: 'ta' } },
      },
      // preferredLanguage takes precedence over stale rawSnapshot.customer.preferred_language
      {
        awb: 'DLV-PREF-OVER-RAW',
        status: 'NDR',
        ndrStatus: 'open',
        preferredLanguage: 'hi',
        rawSnapshot: { status: 'NDR', reason_code: 'ADDRESS_ISSUE', payment_mode: 'COD', customer: { preferred_language: 'en' } },
      },
      // Historical pre-fix conversation mismatch: shipment says hi, latest conversation says en
      {
        awb: 'DLV-CONV-MISMATCH-EN',
        status: 'NDR',
        ndrStatus: 'open',
        preferredLanguage: 'hi',
        rawSnapshot: { status: 'NDR', reason_code: 'ADDRESS_ISSUE', payment_mode: 'COD', customer: { preferred_language: 'hi' } },
      },
      // Conversation in Hindi
      {
        awb: 'DLV-CONV-HI',
        status: 'NDR',
        ndrStatus: 'open',
        preferredLanguage: 'hi',
        rawSnapshot: { status: 'NDR', reason_code: 'ADDRESS_ISSUE', payment_mode: 'COD', customer: { preferred_language: 'hi' } },
      },
      // Conversation switched from en (older) to ta (latest)
      {
        awb: 'DLV-CONV-SWITCH-TA',
        status: 'REATTEMPT_SCHEDULED',
        ndrStatus: 'open',
        preferredLanguage: 'en',
        rawSnapshot: { status: 'REATTEMPT_SCHEDULED', reason_code: 'CUSTOMER_NOT_REACHABLE', payment_mode: 'COD', customer: { preferred_language: 'en' } },
      },
      // Conversation in Hinglish
      {
        awb: 'DLV-CONV-HINGLISH',
        status: 'NDR',
        ndrStatus: 'open',
        preferredLanguage: 'hinglish',
        rawSnapshot: { status: 'NDR', reason_code: 'COD_NOT_READY', payment_mode: 'COD', customer: { preferred_language: 'hinglish' } },
      },
    ]);

    await Conversation.insertMany([
      {
        awb: 'DLV-CONV-MISMATCH-EN',
        language: 'en',
        status: 'escalated_to_ops',
        updatedAt: tNew,
      },
      {
        awb: 'DLV-CONV-HI',
        language: 'hi',
        status: 'escalated_to_ops',
        updatedAt: tNew,
      },
      {
        awb: 'DLV-CONV-SWITCH-TA',
        language: 'en',
        status: 'closed_politely',
        updatedAt: tOld,
      },
      {
        awb: 'DLV-CONV-SWITCH-TA',
        language: 'ta',
        status: 'resolved',
        updatedAt: tNew,
      },
      {
        awb: 'DLV-CONV-HINGLISH',
        language: 'hinglish',
        status: 'active',
        updatedAt: tNew,
      },
    ]);

    const fetchRows = async (query) => {
      const res = await fetch(`${baseUrl}/api/shipments?${query}&limit=50`, { headers: authHeaders('viewer') });
      assert.equal(res.status, 200);
      const json = await res.json();
      return json.data;
    };

    for (const [lang, expectedAwbs] of [
      ['en', ['DLV-CONV-MISMATCH-EN', 'DLV-NOCONV-EN']],
      ['hi', ['DLV-CONV-HI', 'DLV-NOCONV-HI', 'DLV-PREF-OVER-RAW']],
      ['hinglish', ['DLV-CONV-HINGLISH', 'DLV-NOCONV-HINGLISH']],
      ['ta', ['DLV-CONV-SWITCH-TA', 'DLV-NOCONV-TA-RAWONLY']],
    ]) {
      const rows = await fetchRows(`language=${lang}`);
      assert.deepEqual(
        rows.map((r) => r.awb).sort(),
        expectedAwbs,
        `Unexpected AWBs for language=${lang}`
      );
      assert.ok(
        rows.every((r) => r.language === lang),
        `Found row with mismatched displayed language for filter language=${lang}`
      );
    }

    // Combined filters
    const hiEscalated = await fetchRows('language=hi&conversationStatus=escalated_to_ops');
    assert.deepEqual(hiEscalated.map((r) => r.awb), ['DLV-CONV-HI']);

    const enEscalated = await fetchRows('language=en&conversationStatus=escalated_to_ops');
    assert.deepEqual(enEscalated.map((r) => r.awb), ['DLV-CONV-MISMATCH-EN']);

    const hiOpen = await fetchRows('language=hi&shipmentStatus=open');
    assert.deepEqual(hiOpen.map((r) => r.awb), ['DLV-NOCONV-HI']);

    const taAddressPrepaid = await fetchRows('language=ta&failureReason=ADDRESS_ISSUE&paymentMode=PREPAID');
    assert.deepEqual(taAddressPrepaid.map((r) => r.awb), ['DLV-NOCONV-TA-RAWONLY']);

    const enClosedOlder = await fetchRows('language=en&conversationStatus=closed_politely');
    assert.equal(enClosedOlder.length, 0);
  });

  it('serves GET /api/metrics/evaluation-summary with auth, strict allowlist, and graceful missing/malformed handling', async () => {
    // Unauthorized -> 401
    assert.equal((await fetch(`${baseUrl}/api/metrics/evaluation-summary`)).status, 401);

    // Valid real G1 summary -> 200 with exact allowlist (no raw cases/failures/confusionMatrix)
    const okRes = await fetch(`${baseUrl}/api/metrics/evaluation-summary`, {
      headers: authHeaders('viewer'),
    });
    assert.equal(okRes.status, 200);
    const { summary } = await okRes.json();
    assert.equal(summary.source, 'stored_g1_benchmark');
    assert.equal(summary.readOnly, true);
    assert.equal(summary.completeness.totalDataset, 300);
    assert.equal(summary.completeness.evaluatedCount, 300);
    assert.equal(summary.completeness.errorCount, 0);
    assert.equal(summary.completeness.pendingCount, 0);
    assert.equal(summary.overall.accuracyPercent, 100);
    assert.equal(summary.safetyViolations.totalViolations, 0);
    assert.equal('cases' in summary.safetyViolations, false);
    assert.equal('failures' in summary, false);
    assert.equal('confusionMatrix' in summary, false);
    assert.equal('perAction' in summary, false);
    assert.equal(summary.usageAndCost.rescuedShipments, 183);
    assert.equal(summary.usageAndCost.llmCalls, 505);
    assert.equal(summary.usageAndCost.totalTokens, 773109);
    assert.equal(summary.usageAndCost.estimatedCostUsd, 0.105202);
    assert.deepEqual(
      summary.perLanguage.map((r) => [r.language, r.correct, r.total]),
      [
        ['en', 94, 94],
        ['hi', 69, 69],
        ['hinglish', 88, 88],
        ['ta', 49, 49],
      ]
    );

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'eval-summary-test-'));
    try {
      // Missing file -> 404 without path leakage
      app.locals.evalSummaryPath = path.join(tmpDir, 'does-not-exist.json');
      const missingRes = await fetch(`${baseUrl}/api/metrics/evaluation-summary`, {
        headers: authHeaders('viewer'),
      });
      assert.equal(missingRes.status, 404);
      const missingJson = await missingRes.json();
      assert.equal(missingJson.code, 'EVALUATION_SUMMARY_NOT_FOUND');
      assert.equal(missingJson.message.includes(tmpDir), false);

      // Malformed JSON -> 500 without raw content leakage
      const badJsonPath = path.join(tmpDir, 'bad.json');
      await fs.writeFile(badJsonPath, '{not valid json SECRET_MARKER', 'utf8');
      app.locals.evalSummaryPath = badJsonPath;
      const malformedRes = await fetch(`${baseUrl}/api/metrics/evaluation-summary`, {
        headers: authHeaders('viewer'),
      });
      assert.equal(malformedRes.status, 500);
      const malformedJson = await malformedRes.json();
      assert.equal(malformedJson.code, 'EVALUATION_SUMMARY_INVALID');
      assert.equal(malformedJson.message.includes('SECRET_MARKER'), false);

      // Schema-invalid JSON -> 500
      const badSchemaPath = path.join(tmpDir, 'schema-bad.json');
      await fs.writeFile(badSchemaPath, JSON.stringify({ generatedAt: '2026-12-23T00:00:00Z' }), 'utf8');
      app.locals.evalSummaryPath = badSchemaPath;
      const schemaRes = await fetch(`${baseUrl}/api/metrics/evaluation-summary`, {
        headers: authHeaders('viewer'),
      });
      assert.equal(schemaRes.status, 500);
      assert.equal((await schemaRes.json()).code, 'EVALUATION_SUMMARY_INVALID');
    } finally {
      delete app.locals.evalSummaryPath;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
