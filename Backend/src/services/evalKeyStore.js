import crypto from 'node:crypto';

const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000;
const keyCache = new Map();

export function hashApiKey(apiKey) {
  return crypto.createHash('sha256').update(String(apiKey || '')).digest('hex').slice(0, 16);
}

/**
 * Ephemeral in-memory storage for per-conversation evaluator TMS API keys.
 * Keys are never written to MongoDB or logged.
 */
export function setEvalTmsApiKey(conversationId, apiKey, ttlMs = DEFAULT_TTL_MS) {
  if (!conversationId || !apiKey) return;
  keyCache.set(String(conversationId), {
    apiKey: String(apiKey).trim(),
    expiresAt: Date.now() + ttlMs,
  });
}

export function getEvalTmsApiKey(conversationId) {
  const entry = keyCache.get(String(conversationId));
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    keyCache.delete(String(conversationId));
    return null;
  }
  return entry.apiKey;
}

export function clearEvalTmsApiKey(conversationId) {
  keyCache.delete(String(conversationId));
}
