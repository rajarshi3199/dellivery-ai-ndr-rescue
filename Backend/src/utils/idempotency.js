import crypto from 'node:crypto';

function canonicalize(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalize(value[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Produces a stable, deterministic logical key for deduplicating actions and
 * deriving a reusable Idempotency-Key header.
 */
export function buildLogicalActionKey({ actionType, awb = '', payload = {} }) {
  const normalizedAwb = String(awb).trim().toUpperCase();
  const normalizedType = String(actionType).trim().toLowerCase();
  const serializedPayload = JSON.stringify(canonicalize(payload));
  const digest = crypto
    .createHash('sha256')
    .update(`${normalizedType}|${normalizedAwb}|${serializedPayload}`)
    .digest('hex');
  return `${normalizedType}:${normalizedAwb || 'global'}:${digest.slice(0, 24)}`;
}

export function buildIdempotencyKey(logicalKey) {
  const digest = crypto.createHash('sha256').update(String(logicalKey)).digest('hex');
  return `ndr-${digest.slice(0, 32)}`;
}
