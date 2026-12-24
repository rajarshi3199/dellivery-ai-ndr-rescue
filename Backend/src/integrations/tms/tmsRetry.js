import {
  classifyAxiosError,
  TmsAmbiguousWriteError,
  TmsRateLimitError,
} from './tmsErrors.js';

export function computeBackoffDelayMs(attempt, { baseDelayMs = 300, maxDelayMs = 8000, randomFn = Math.random } = {}) {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
  // Equal jitter: half deterministic floor + half random jitter
  return Math.floor(exp / 2 + randomFn() * (exp / 2));
}

/**
 * Executes a TMS operation with bounded exponential backoff + jitter for 5xx/network errors
 * and honors Retry-After on HTTP 429.
 *
 * For write operations:
 * - Requires an idempotencyKey to safely retry.
 * - If a network error/timeout occurs without an HTTP response, converts to TmsAmbiguousWriteError
 *   when retries are exhausted (or immediately if allowNetworkRetryOnWrite is false).
 */
export async function executeWithRetry(
  fn,
  {
    maxRetries = 3,
    baseDelayMs = 300,
    maxDelayMs = 8000,
    isWrite = false,
    idempotencyKey = null,
    allowNetworkRetryOnWrite = true,
    onRateLimit = null,
    onRetry = null,
    sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    randomFn = Math.random,
  } = {}
) {
  if (isWrite && !idempotencyKey) {
    throw new Error('Write operations require an explicit Idempotency-Key before execution.');
  }

  let attempt = 0;

  while (true) {
    attempt += 1;
    try {
      return await fn(attempt);
    } catch (rawError) {
      const err = classifyAxiosError(rawError);

      if (err instanceof TmsRateLimitError && onRateLimit) {
        onRateLimit(err.retryAfterMs);
      }

      const isNetworkOrTimeout =
        err.code === 'TMS_NETWORK_ERROR' || err.code === 'TMS_TIMEOUT';

      if (isWrite && isNetworkOrTimeout && !allowNetworkRetryOnWrite) {
        throw new TmsAmbiguousWriteError(
          `Write outcome is ambiguous due to ${err.code}; reconcile shipment state before retrying.`,
          { idempotencyKey, cause: err }
        );
      }

      if (!err.retryable || attempt > maxRetries) {
        if (isWrite && isNetworkOrTimeout) {
          throw new TmsAmbiguousWriteError(
            `Write outcome is ambiguous after ${attempt} attempt(s) due to ${err.code}; reconcile shipment state before retrying.`,
            { idempotencyKey, cause: err }
          );
        }
        throw err;
      }

      const delayMs =
        err instanceof TmsRateLimitError
          ? Math.max(err.retryAfterMs, 100)
          : computeBackoffDelayMs(attempt, { baseDelayMs, maxDelayMs, randomFn });

      if (onRetry) {
        onRetry({ attempt, maxRetries, delayMs, error: err, isWrite, hasIdempotencyKey: Boolean(idempotencyKey) });
      }

      await sleepFn(delayMs);
    }
  }
}
