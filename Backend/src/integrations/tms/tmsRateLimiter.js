/**
 * Enforces a strict rolling-window request limit (<= 30 requests per minute per API key)
 * and honors global Retry-After cooldowns triggered by HTTP 429 responses.
 */
export class TmsRateLimiter {
  constructor({ maxRequestsPerMinute = 30, windowMs = 60_000, clock = () => Date.now(), sleepFn = null } = {}) {
    if (maxRequestsPerMinute <= 0 || maxRequestsPerMinute > 30) {
      throw new Error('maxRequestsPerMinute must be between 1 and 30 for the Dellivery TMS API.');
    }
    this.maxRequestsPerMinute = maxRequestsPerMinute;
    this.windowMs = windowMs;
    this.clock = clock;
    this.sleepFn = sleepFn || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.timestamps = [];
    this.cooldownUntilMs = 0;
    this.queue = Promise.resolve();
  }

  /**
   * Registers a server-instructed Retry-After cooldown shared by all queued requests.
   */
  applyCooldown(retryAfterMs) {
    if (!Number.isFinite(retryAfterMs) || retryAfterMs <= 0) return;
    const target = this.clock() + retryAfterMs;
    if (target > this.cooldownUntilMs) {
      this.cooldownUntilMs = target;
    }
  }

  _prune(now) {
    const cutoff = now - this.windowMs;
    while (this.timestamps.length > 0 && this.timestamps[0] <= cutoff) {
      this.timestamps.shift();
    }
  }

  /**
   * Serializes slot acquisition so concurrent callers cannot exceed the 30 req/min cap.
   */
  acquire() {
    const ticket = this.queue.then(async () => {
      while (true) {
        const now = this.clock();

        if (this.cooldownUntilMs > now) {
          await this.sleepFn(this.cooldownUntilMs - now);
          continue;
        }

        this._prune(now);

        if (this.timestamps.length < this.maxRequestsPerMinute) {
          this.timestamps.push(now);
          return;
        }

        const waitMs = Math.max(1, this.timestamps[0] + this.windowMs - now);
        await this.sleepFn(waitMs);
      }
    });

    this.queue = ticket.catch(() => {});
    return ticket;
  }

  getStats() {
    const now = this.clock();
    this._prune(now);
    return {
      maxRequestsPerMinute: this.maxRequestsPerMinute,
      requestsInWindow: this.timestamps.length,
      cooldownRemainingMs: Math.max(0, this.cooldownUntilMs - now),
    };
  }
}
