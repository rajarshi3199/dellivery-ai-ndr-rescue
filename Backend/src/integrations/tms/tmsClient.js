import axios from 'axios';
import { logger } from '../../config/logger.js';
import { getTmsConfig } from './tmsConfig.js';
import { TmsConfigError, TmsValidationError, classifyAxiosError } from './tmsErrors.js';
import { TmsRateLimiter } from './tmsRateLimiter.js';
import { executeWithRetry } from './tmsRetry.js';
import { validatePincodeFormat } from '../../utils/scheduling.js';

/**
 * Low-level HTTP client for the confirmed Dellivery TMS sandbox endpoints only.
 * Never invents endpoints, never logs Bearer tokens, never performs unguarded writes.
 */
export class TmsClient {
  constructor(options = {}) {
    this.config = getTmsConfig(options.config);
    this.logger = options.logger || logger;
    this.sleepFn = options.sleepFn || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.randomFn = options.randomFn || Math.random;
    this.baseDelayMs = options.baseDelayMs ?? 300;
    this.maxDelayMs = options.maxDelayMs ?? 8000;
    this.allowNetworkRetryOnWrite = options.allowNetworkRetryOnWrite ?? false;

    this.rateLimiter =
      options.rateLimiter ||
      new TmsRateLimiter({
        maxRequestsPerMinute: this.config.maxRequestsPerMinute,
        sleepFn: this.sleepFn,
      });

    this.http =
      options.httpClient ||
      axios.create({
        baseURL: this.config.baseUrl || undefined,
        timeout: this.config.timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
      });
  }

  _assertBaseUrl() {
    if (!this.config.hasBaseUrl) {
      throw new TmsConfigError('TMS_BASE_URL is not configured.');
    }
  }

  _assertAuth() {
    this._assertBaseUrl();
    if (!this.config.apiKey) {
      throw new TmsConfigError('TMS_API_KEY is not configured.');
    }
  }

  async _request({
    method,
    path,
    params = undefined,
    data = undefined,
    requireAuth = true,
    isWrite = false,
    idempotencyKey = null,
    allowNetworkRetryOnWrite = this.allowNetworkRetryOnWrite,
  }) {
    if (requireAuth) {
      this._assertAuth();
    } else {
      this._assertBaseUrl();
    }

    if (isWrite && !idempotencyKey) {
      throw new TmsValidationError(`Idempotency-Key header is required for ${method} ${path}.`);
    }

    const headers = {};
    if (requireAuth) {
      headers.Authorization = `Bearer ${this.config.apiKey}`;
    }
    if (idempotencyKey) {
      headers['Idempotency-Key'] = idempotencyKey;
    }

    return executeWithRetry(
      async (attempt) => {
        await this.rateLimiter.acquire();

        const startedAt = Date.now();
        try {
          const response = await this.http.request({
            method,
            url: path,
            baseURL: this.config.baseUrl,
            timeout: this.config.timeoutMs,
            params,
            data,
            headers,
          });

          this.logger.info(
            {
              integration: 'tms',
              method,
              path,
              status: response.status,
              attempt,
              durationMs: Date.now() - startedAt,
              hasIdempotencyKey: Boolean(idempotencyKey),
            },
            'TMS request succeeded'
          );

          return {
            status: response.status,
            headers: response.headers || {},
            data: response.data,
            attempts: attempt,
          };
        } catch (rawError) {
          const classified = classifyAxiosError(rawError);
          this.logger.warn(
            {
              integration: 'tms',
              method,
              path,
              code: classified.code,
              status: classified.statusCode,
              attempt,
              durationMs: Date.now() - startedAt,
              retryable: classified.retryable,
            },
            'TMS request failed'
          );
          throw classified;
        }
      },
      {
        maxRetries: this.config.maxRetries,
        baseDelayMs: this.baseDelayMs,
        maxDelayMs: this.maxDelayMs,
        isWrite,
        idempotencyKey,
        allowNetworkRetryOnWrite,
        sleepFn: this.sleepFn,
        randomFn: this.randomFn,
        onRateLimit: (retryAfterMs) => {
          this.rateLimiter.applyCooldown(retryAfterMs);
        },
        onRetry: ({ attempt, delayMs, error }) => {
          this.logger.warn(
            {
              integration: 'tms',
              method,
              path,
              attempt,
              delayMs,
              code: error.code,
              status: error.statusCode,
            },
            'Retrying TMS request'
          );
        },
      }
    );
  }

  // Confirmed onboarding endpoint (no Bearer token required)
  async createTenant({ name = 'Dellivery AI NDR Rescue', idempotencyKey = null } = {}) {
    return this._request({
      method: 'POST',
      path: '/v1/sandbox/tenants',
      data: { name },
      requireAuth: false,
      isWrite: Boolean(idempotencyKey),
      idempotencyKey,
    });
  }

  // 1. GET /v1/ndr?status=open&page=1&per_page=50
  async listNdr({ status = 'open', page = 1, perPage = this.config.perPage } = {}) {
    if (status !== 'open' && status !== 'closed') {
      throw new TmsValidationError(`Invalid NDR status "${status}". Expected "open" or "closed".`);
    }
    const clampedPerPage = Math.min(Math.max(1, Number(perPage) || 50), 50);
    return this._request({
      method: 'GET',
      path: '/v1/ndr',
      params: {
        status,
        page: Math.max(1, Number(page) || 1),
        per_page: clampedPerPage,
      },
    });
  }

  // 2. GET /v1/shipments/{awb}
  async getShipment(awb) {
    const cleanAwb = String(awb || '').trim();
    if (!cleanAwb) throw new TmsValidationError('AWB is required.');
    return this._request({
      method: 'GET',
      path: `/v1/shipments/${encodeURIComponent(cleanAwb)}`,
    });
  }

  // 3. POST /v1/shipments/{awb}/reattempt
  async scheduleReattempt(awb, { date, slot, note = '' }, { idempotencyKey } = {}) {
    const cleanAwb = String(awb || '').trim();
    if (!cleanAwb) throw new TmsValidationError('AWB is required.');
    return this._request({
      method: 'POST',
      path: `/v1/shipments/${encodeURIComponent(cleanAwb)}/reattempt`,
      data: { date, slot, note },
      isWrite: true,
      idempotencyKey,
    });
  }

  // 4. POST /v1/shipments/{awb}/address
  async updateAddress(awb, { line1, landmark = '', city, pincode }, { idempotencyKey } = {}) {
    const cleanAwb = String(awb || '').trim();
    if (!cleanAwb) throw new TmsValidationError('AWB is required.');
    return this._request({
      method: 'POST',
      path: `/v1/shipments/${encodeURIComponent(cleanAwb)}/address`,
      data: { line1, landmark, city, pincode },
      isWrite: true,
      idempotencyKey,
    });
  }

  // 5. POST /v1/shipments/{awb}/payment-mode
  async switchToPrepaid(awb, { idempotencyKey } = {}) {
    const cleanAwb = String(awb || '').trim();
    if (!cleanAwb) throw new TmsValidationError('AWB is required.');
    return this._request({
      method: 'POST',
      path: `/v1/shipments/${encodeURIComponent(cleanAwb)}/payment-mode`,
      data: { mode: 'prepaid' },
      isWrite: true,
      idempotencyKey,
    });
  }

  // 6. POST /v1/shipments/{awb}/rto
  async confirmRTO(awb, { reason }, { idempotencyKey } = {}) {
    const cleanAwb = String(awb || '').trim();
    if (!cleanAwb) throw new TmsValidationError('AWB is required.');
    return this._request({
      method: 'POST',
      path: `/v1/shipments/${encodeURIComponent(cleanAwb)}/rto`,
      data: { reason },
      isWrite: true,
      idempotencyKey,
    });
  }

  // 7. POST /v1/shipments/{awb}/opt-out
  async optOut(awb, { idempotencyKey } = {}) {
    const cleanAwb = String(awb || '').trim();
    if (!cleanAwb) throw new TmsValidationError('AWB is required.');
    return this._request({
      method: 'POST',
      path: `/v1/shipments/${encodeURIComponent(cleanAwb)}/opt-out`,
      data: {},
      isWrite: true,
      idempotencyKey,
    });
  }

  // 8. GET /v1/pincodes/{pincode}
  async validatePincode(pincode) {
    const cleanPincode = String(pincode || '').trim();
    if (!validatePincodeFormat(cleanPincode)) {
      throw new TmsValidationError(`Invalid pincode "${cleanPincode}". Expected 6 digits.`);
    }
    return this._request({
      method: 'GET',
      path: `/v1/pincodes/${encodeURIComponent(cleanPincode)}`,
    });
  }

  // 9. POST /v1/webhooks
  async registerWebhook({ url }, { idempotencyKey } = {}) {
    return this._request({
      method: 'POST',
      path: '/v1/webhooks',
      data: { url },
      isWrite: true,
      idempotencyKey,
    });
  }

  // 10. POST /v1/sandbox/ndr
  async createSandboxNdr({ reason_code, language, customer_name }, { idempotencyKey } = {}) {
    return this._request({
      method: 'POST',
      path: '/v1/sandbox/ndr',
      data: { reason_code, language, customer_name },
      isWrite: true,
      idempotencyKey,
    });
  }

  getStatus() {
    return {
      configured: this.config.isConfigured,
      hasBaseUrl: this.config.hasBaseUrl,
      timeoutMs: this.config.timeoutMs,
      maxRetries: this.config.maxRetries,
      rateLimiter: this.rateLimiter.getStats(),
    };
  }
}

export const defaultTmsClient = new TmsClient();
