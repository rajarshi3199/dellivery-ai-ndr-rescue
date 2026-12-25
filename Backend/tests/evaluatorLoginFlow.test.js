import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { env } from '../src/config/env.js';
import authRoutes from '../src/routes/authRoutes.js';
import tmsRoutes from '../src/routes/tmsRoutes.js';
import {
  DEFAULT_SESSION,
  STORAGE_KEY,
  applySessionHeaders,
  buildAuthHeaders,
  buildCandidateSession,
  buildVerifiedSession,
  isStaleAuthResponse,
  normalizeStoredSession,
  readStoredSession,
  removeStoredSession,
  sessionsMatch,
  writeStoredSession,
} from '../../Frontend/src/utils/authSession.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function requestJson(baseUrl, reqPath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, baseUrl);
    const req = http.request(
      url,
      { method, headers },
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
    req.end();
  });
}

describe('Evaluator login flow & session restoration', () => {
  it('applySessionHeaders never overwrites explicit caller headers with stale sessionStorage values', () => {
    const staleSession = {
      operatorId: 'old-op',
      role: 'operator',
      apiKey: 'stale-old-key',
    };
    const explicitHeaders = {
      Authorization: 'Bearer fresh-evaluator-key',
      'x-operator-id': 'eval-user',
      'x-operator-role': 'viewer',
    };
    applySessionHeaders(explicitHeaders, staleSession);
    assert.equal(explicitHeaders.Authorization, 'Bearer fresh-evaluator-key');
    assert.equal(explicitHeaders['x-operator-id'], 'eval-user');
    assert.equal(explicitHeaders['x-operator-role'], 'viewer');

    // Works with AxiosHeaders-like case-insensitive get/set objects too
    const map = new Map([['authorization', 'Bearer fresh-axios-key']]);
    const axiosLike = {
      get: (k) => map.get(String(k).toLowerCase()),
      set: (k, v) => map.set(String(k).toLowerCase(), v),
    };
    applySessionHeaders(axiosLike, staleSession);
    assert.equal(axiosLike.get('Authorization'), 'Bearer fresh-axios-key');
    assert.equal(axiosLike.get('x-operator-id'), 'old-op');
    assert.equal(axiosLike.get('x-operator-role'), 'operator');
  });

  it('buildVerifiedSession enforces server evaluator role and readOnly even if client selected operator', () => {
    const candidate = buildCandidateSession({
      operatorId: 'reviewer-1',
      role: 'admin',
      apiKey: 'eval-token-placeholder',
    });
    assert.equal(candidate.role, 'admin');
    assert.equal(candidate.isEvaluator, false);

    const verified = buildVerifiedSession(candidate, {
      id: 'reviewer-1',
      role: 'viewer',
      isEvaluator: true,
      readOnly: true,
      authenticated: true,
    });
    assert.equal(verified.role, 'viewer');
    assert.equal(verified.isEvaluator, true);
    assert.equal(verified.readOnly, true);
    assert.equal(verified.apiKey, 'eval-token-placeholder');
    assert.equal(sessionsMatch(candidate, verified), false);
  });

  it('restores evaluator session cleanly from sessionStorage across browser refreshes', () => {
    const storage = createMemoryStorage();
    const evaluatorSession = {
      operatorId: 'reviewer-1',
      role: 'viewer',
      apiKey: 'eval-session-token',
      isEvaluator: true,
      readOnly: true,
    };
    writeStoredSession(evaluatorSession, storage);
    const restored = readStoredSession(storage);
    assert.deepEqual(restored, evaluatorSession);
    assert.equal(sessionsMatch(restored, evaluatorSession), true);

    // Tampered storage claiming admin with isEvaluator=true is forced back to read-only viewer
    const tampered = normalizeStoredSession(
      JSON.stringify({ ...evaluatorSession, role: 'admin', readOnly: false, isEvaluator: true })
    );
    assert.equal(tampered.role, 'viewer');
    assert.equal(tampered.readOnly, true);
    assert.equal(tampered.isEvaluator, true);

    // Corrupted JSON falls back cleanly to DEFAULT_SESSION
    storage.setItem(STORAGE_KEY, '{not-json');
    assert.deepEqual(readStoredSession(storage), DEFAULT_SESSION);

    removeStoredSession(storage);
    assert.deepEqual(readStoredSession(storage), DEFAULT_SESSION);
  });

  it('isStaleAuthResponse detects pre-login 401s so they cannot reopen the modal after login', () => {
    const preLogin401 = {
      response: { status: 401 },
      config: { headers: {} },
    };
    assert.equal(isStaleAuthResponse(preLogin401, 'new-eval-key'), true);

    const oldKey401 = {
      response: { status: 401 },
      config: { headers: { Authorization: 'Bearer old-key' } },
    };
    assert.equal(isStaleAuthResponse(oldKey401, 'new-eval-key'), true);

    const currentKey401 = {
      response: { status: 401 },
      config: { headers: { Authorization: 'Bearer new-eval-key' } },
    };
    assert.equal(isStaleAuthResponse(currentKey401, 'new-eval-key'), false);

    const non401 = {
      response: { status: 500 },
      config: { headers: {} },
    };
    assert.equal(isStaleAuthResponse(non401, 'new-eval-key'), false);
  });

  it('frontend auth wiring prevents manual-refresh bug, premature modal close, and missing re-render', () => {
    const authCtx = fs.readFileSync(
      path.join(repoRoot, 'Frontend/src/context/AuthContext.jsx'),
      'utf8'
    );
    const mainLayout = fs.readFileSync(
      path.join(repoRoot, 'Frontend/src/layouts/MainLayout.jsx'),
      'utf8'
    );
    const modal = fs.readFileSync(
      path.join(repoRoot, 'Frontend/src/components/OperatorAuthModal.jsx'),
      'utf8'
    );
    const apiClient = fs.readFileSync(
      path.join(repoRoot, 'Frontend/src/services/apiClient.js'),
      'utf8'
    );

    assert.match(authCtx, /verifySeqRef/);
    assert.match(authCtx, /setAuthVersion\(/);
    assert.match(authCtx, /await verifyWithServer\(candidate/);
    assert.match(authCtx, /Read-only|isStaleAuthResponse/);
    assert.match(mainLayout, /<Outlet\s+key=\{authVersion\}\s*\/>/);
    assert.match(mainLayout, /Read-only Evaluator Mode/);
    assert.match(modal, /await saveSession\(/);
    assert.match(modal, /Verifying\.\.\./);
    assert.match(apiClient, /applySessionHeaders/);
  });
});

describe('Server GET /api/auth/session verification for evaluator & operator keys', () => {
  const prevEnv = {
    NODE_ENV: env.NODE_ENV,
    OPERATOR_API_KEY: env.OPERATOR_API_KEY,
    EVALUATOR_API_KEY: env.EVALUATOR_API_KEY,
  };
  let server;
  let baseUrl;

  before(async () => {
    env.NODE_ENV = 'test';
    env.OPERATOR_API_KEY = 'test-op-login-key';
    env.EVALUATOR_API_KEY = 'test-eval-login-key';

    const app = express();
    app.use('/api/auth', authRoutes);
    app.use('/api/tms', tmsRoutes);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    env.NODE_ENV = prevEnv.NODE_ENV;
    env.OPERATOR_API_KEY = prevEnv.OPERATOR_API_KEY;
    env.EVALUATOR_API_KEY = prevEnv.EVALUATOR_API_KEY;
    await new Promise((resolve) => server.close(resolve));
  });

  it('verifies EVALUATOR_API_KEY as viewer/read-only even when client sends admin role header', async () => {
    const candidate = buildCandidateSession({
      operatorId: 'eval-guest',
      role: 'admin',
      apiKey: 'test-eval-login-key',
    });
    const res = await requestJson(baseUrl, '/api/auth/session', {
      headers: buildAuthHeaders(candidate),
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.session.role, 'viewer');
    assert.equal(res.body.session.isEvaluator, true);
    assert.equal(res.body.session.readOnly, true);

    const verified = buildVerifiedSession(candidate, res.body.session);
    assert.equal(verified.role, 'viewer');
    assert.equal(verified.isEvaluator, true);
    assert.equal(verified.readOnly, true);

    // Evaluator write remains blocked with HTTP 403
    const writeRes = await requestJson(baseUrl, '/api/tms/sync', {
      method: 'POST',
      headers: buildAuthHeaders(verified),
    });
    assert.equal(writeRes.status, 403);
  });

  it('rejects invalid keys with 401 so login modal remains open with error', async () => {
    const candidate = buildCandidateSession({
      operatorId: 'eval-guest',
      role: 'operator',
      apiKey: 'wrong-key',
    });
    const res = await requestJson(baseUrl, '/api/auth/session', {
      headers: buildAuthHeaders(candidate),
    });
    assert.equal(res.status, 401);
  });

  it('preserves OPERATOR_API_KEY role and non-evaluator flags', async () => {
    const candidate = buildCandidateSession({
      operatorId: 'ops-ananya',
      role: 'operator',
      apiKey: 'test-op-login-key',
    });
    const res = await requestJson(baseUrl, '/api/auth/session', {
      headers: buildAuthHeaders(candidate),
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.session.role, 'operator');
    assert.equal(res.body.session.isEvaluator, false);
    assert.equal(res.body.session.readOnly, false);
  });
});
