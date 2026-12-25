import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import { resolveApiBaseUrl } from '../../Frontend/src/utils/apiUrl.js';
import { env } from '../src/config/env.js';
import app from '../src/app.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/dellivery_ndr_rescue_api_url_test';

describe('API Base URL Normalization & /api/tms/sync/status Route Contract', () => {
  let server;
  let baseUrl;
  let prevKey;

  before(async () => {
    prevKey = env.OPERATOR_API_KEY;
    env.OPERATOR_API_KEY = 'api-url-test-secret';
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

  it('normalizes VITE_API_BASE_URL consistently without duplicating or dropping /api', () => {
    assert.equal(resolveApiBaseUrl(undefined), '/api');
    assert.equal(resolveApiBaseUrl(''), '/api');
    assert.equal(resolveApiBaseUrl('   '), '/api');
    assert.equal(resolveApiBaseUrl('/api'), '/api');
    assert.equal(resolveApiBaseUrl('/api/'), '/api');
    assert.equal(
      resolveApiBaseUrl('https://dellivery-ai-ndr-rescue.onrender.com'),
      'https://dellivery-ai-ndr-rescue.onrender.com/api'
    );
    assert.equal(
      resolveApiBaseUrl('https://dellivery-ai-ndr-rescue.onrender.com/'),
      'https://dellivery-ai-ndr-rescue.onrender.com/api'
    );
    assert.equal(
      resolveApiBaseUrl('https://dellivery-ai-ndr-rescue.onrender.com/api'),
      'https://dellivery-ai-ndr-rescue.onrender.com/api'
    );
    assert.equal(
      resolveApiBaseUrl('https://dellivery-ai-ndr-rescue.onrender.com/api///'),
      'https://dellivery-ai-ndr-rescue.onrender.com/api'
    );
    assert.equal(
      resolveApiBaseUrl('  https://example.com/backend  '),
      'https://example.com/backend/api'
    );
  });

  it('serves GET /api/tms/sync/status (protected) and rejects /tms/sync/status without /api', async () => {
    // Missing /api prefix -> 404 Route not found
    const badPath = await fetch(`${baseUrl}/tms/sync/status?status=open`);
    assert.equal(badPath.status, 404);
    const badJson = await badPath.json();
    assert.equal(badJson.message, 'Route not found: GET /tms/sync/status?status=open');

    // Correct /api prefix without auth -> 401 (proves route IS registered)
    const unauth = await fetch(`${baseUrl}/api/tms/sync/status?status=open`);
    assert.equal(unauth.status, 401);

    // Correct /api prefix with viewer auth -> 200
    const ok = await fetch(`${baseUrl}/api/tms/sync/status?status=open`, {
      headers: {
        Authorization: 'Bearer api-url-test-secret',
        'x-operator-role': 'viewer',
      },
    });
    assert.equal(ok.status, 200);
    const okJson = await ok.json();
    assert.equal(okJson.status, 'ok');
    assert.equal('progress' in okJson, true);
  });

  it('returns clean health, DB, TMS, and LLM status on /api/health and /api/tms/health', async () => {
    const h = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(h.status, 'ok');
    assert.equal(h.database.state, 'connected');
    assert.equal(typeof h.integrations.tmsConfigured, 'boolean');
    assert.equal(typeof h.integrations.llmConfigured, 'boolean');

    const th = await (await fetch(`${baseUrl}/api/tms/health`)).json();
    assert.equal(th.status, 'ok');
    assert.equal(typeof th.tms.configured, 'boolean');
    assert.equal(th.database.state, 'connected');
  });
});
