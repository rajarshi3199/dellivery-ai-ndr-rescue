export const STORAGE_KEY = 'dellivery_operator_session';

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
