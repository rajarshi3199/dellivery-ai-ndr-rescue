export const STORAGE_KEY = 'dellivery_operator_session';
export const DEMO_SESSION_ID_KEY = 'dellivery_demo_session_id';
export const DEMO_SESSION_ID_REGEX = /^[a-f0-9]{32,64}$/i;

export const DEFAULT_SESSION = {
  operatorId: 'ops-local',
  role: 'operator',
  apiKey: '',
  isEvaluator: false,
  readOnly: false,
};

export function normalizeStoredSession(raw) {
  if (!raw) return { ...DEFAULT_SESSION };
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SESSION };
    const role = String(parsed.role || DEFAULT_SESSION.role).trim().toLowerCase() || DEFAULT_SESSION.role;
    const isEvaluator = Boolean(parsed.isEvaluator);
    return {
      operatorId: String(parsed.operatorId || DEFAULT_SESSION.operatorId).trim() || DEFAULT_SESSION.operatorId,
      role: isEvaluator ? 'viewer' : role,
      apiKey: String(parsed.apiKey || '').trim(),
      isEvaluator,
      readOnly: isEvaluator || Boolean(parsed.readOnly) || role === 'viewer',
    };
  } catch {
    return { ...DEFAULT_SESSION };
  }
}

export function readStoredSession(storage = globalThis.sessionStorage) {
  try {
    return normalizeStoredSession(storage?.getItem(STORAGE_KEY));
  } catch {
    return { ...DEFAULT_SESSION };
  }
}

export function writeStoredSession(session, storage = globalThis.sessionStorage) {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // ignore storage write errors
  }
}

export function removeStoredSession(storage = globalThis.sessionStorage) {
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage remove errors
  }
}

export function buildCandidateSession(next = {}) {
  const operatorId = String(next.operatorId || DEFAULT_SESSION.operatorId).trim() || DEFAULT_SESSION.operatorId;
  const role = String(next.role || DEFAULT_SESSION.role).trim().toLowerCase() || DEFAULT_SESSION.role;
  const apiKey = String(next.apiKey || '').trim();
  return {
    operatorId,
    role,
    apiKey,
    isEvaluator: false,
    readOnly: role === 'viewer',
  };
}

export function buildAuthHeaders(candidate = {}) {
  const headers = {};
  if (candidate.apiKey) headers.Authorization = `Bearer ${candidate.apiKey}`;
  if (candidate.operatorId) headers['x-operator-id'] = candidate.operatorId;
  if (candidate.role) headers['x-operator-role'] = candidate.role;
  return headers;
}

export function buildVerifiedSession(candidate = {}, serverSession = {}) {
  const isEvaluator = Boolean(serverSession.isEvaluator);
  const role = isEvaluator
    ? 'viewer'
    : String(serverSession.role || candidate.role || DEFAULT_SESSION.role).trim().toLowerCase();
  return {
    operatorId:
      String(candidate.operatorId || serverSession.id || DEFAULT_SESSION.operatorId).trim() ||
      DEFAULT_SESSION.operatorId,
    role,
    apiKey: String(candidate.apiKey || '').trim(),
    isEvaluator,
    readOnly: isEvaluator || Boolean(serverSession.readOnly) || role === 'viewer',
  };
}

export function sessionsMatch(a, b) {
  if (!a || !b) return false;
  return (
    a.operatorId === b.operatorId &&
    a.role === b.role &&
    a.apiKey === b.apiKey &&
    Boolean(a.isEvaluator) === Boolean(b.isEvaluator) &&
    Boolean(a.readOnly) === Boolean(b.readOnly)
  );
}

export function readHeader(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  const target = String(name).toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) return headers[key];
  }
  return undefined;
}

export function hasHeader(headers, name) {
  const val = readHeader(headers, name);
  return val !== undefined && val !== null && String(val).trim() !== '';
}

export function setHeader(headers, name, value) {
  if (!headers) return;
  if (typeof headers.set === 'function') {
    headers.set(name, value);
    return;
  }
  headers[name] = value;
}

/**
 * Applies stored session headers ONLY when the caller did not explicitly provide them.
 * Prevents stale sessionStorage keys/roles from clobbering fresh verification requests.
 */
export function applySessionHeaders(headers, session) {
  if (!headers || !session) return headers;
  if (session.apiKey && !hasHeader(headers, 'Authorization')) {
    setHeader(headers, 'Authorization', `Bearer ${session.apiKey}`);
  }
  if (session.operatorId && !hasHeader(headers, 'x-operator-id')) {
    setHeader(headers, 'x-operator-id', session.operatorId);
  }
  if (session.role && !hasHeader(headers, 'x-operator-role')) {
    setHeader(headers, 'x-operator-role', session.role);
  }
  return headers;
}

/**
 * Returns true if a 401 error originated from a request sent with a different
 * Authorization bearer token than the currently active session API key.
 */
export function isStaleAuthResponse(error, currentApiKey) {
  if (!error || error?.response?.status !== 401) return false;
  const sentAuth = String(readHeader(error?.config?.headers, 'Authorization') || '').trim();
  const expectedAuth = currentApiKey ? `Bearer ${String(currentApiKey).trim()}` : '';
  return sentAuth !== expectedAuth;
}

/**
 * Determines whether the app should route requests to the isolated /api/demo/* sandbox.
 * Demo Mode is active whenever no production API key is stored in sessionStorage.
 */
export function isDemoModeActive(storage = globalThis.sessionStorage) {
  const stored = readStoredSession(storage);
  return !stored.apiKey;
}

/**
 * Routes requests to /demo/* when in Hackathon Demo Mode unless explicitly bypassed
 * (e.g., when verifying a real OPERATOR_API_KEY / EVALUATOR_API_KEY at /auth/session).
 */
export function resolveDemoRequestUrl(url, { isDemo = false, skipDemoPrefix = false } = {}) {
  const raw = String(url || '');
  if (!isDemo || skipDemoPrefix) return raw;
  const normalized = raw.startsWith('/') ? raw : `/${raw}`;
  if (normalized === '/demo' || normalized.startsWith('/demo/')) return normalized;
  return `/demo${normalized}`;
}

/**
 * Strips any authentication headers from outgoing demo requests so production
 * credentials can never leak onto public sandbox endpoints.
 */
export function stripAuthHeaders(headers) {
  if (!headers) return headers;
  const names = ['Authorization', 'x-operator-id', 'x-operator-role', 'x-operator-key'];
  for (const name of names) {
    if (typeof headers.delete === 'function') {
      headers.delete(name);
    } else {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === name.toLowerCase()) {
          delete headers[key];
        }
      }
    }
  }
  return headers;
}

export function stripDemoSessionHeader(headers) {
  if (!headers) return headers;
  if (typeof headers.delete === 'function') {
    headers.delete('X-Demo-Session-Id');
  } else {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'x-demo-session-id') {
        delete headers[key];
      }
    }
  }
  return headers;
}

export function generateDemoSessionId() {
  const bytes = new Uint8Array(32);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    throw new Error('Secure Web Crypto API is required to generate a demo session ID.');
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function isValidDemoSessionId(value) {
  return typeof value === 'string' && DEMO_SESSION_ID_REGEX.test(value.trim());
}

export function getOrCreateDemoSessionId(storage = globalThis.sessionStorage) {
  try {
    const existing = storage?.getItem(DEMO_SESSION_ID_KEY);
    if (isValidDemoSessionId(existing)) return existing.trim().toLowerCase();
  } catch {
    // ignore storage read error
  }
  const fresh = generateDemoSessionId();
  try {
    storage?.setItem(DEMO_SESSION_ID_KEY, fresh);
  } catch {
    // ignore storage write error
  }
  return fresh;
}

export function rotateDemoSessionId(storage = globalThis.sessionStorage) {
  const fresh = generateDemoSessionId();
  try {
    storage?.setItem(DEMO_SESSION_ID_KEY, fresh);
  } catch {
    // ignore storage write error
  }
  return fresh;
}
