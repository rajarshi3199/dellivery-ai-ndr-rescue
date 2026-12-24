import { env } from '../../config/env.js';

export const DEFAULT_TMS_PER_PAGE = 50;
export const DEFAULT_TMS_MAX_RPM = 30;

export function getTmsConfig(overrides = {}) {
  const baseUrl = String(overrides.baseUrl ?? env.TMS_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const apiKey = String(overrides.apiKey ?? env.TMS_API_KEY ?? '').trim();
  const timeoutMs = Number(overrides.timeoutMs ?? env.TMS_TIMEOUT_MS ?? 10000);
  const maxRequestsPerMinute = Math.min(
    Number(overrides.maxRequestsPerMinute ?? env.TMS_MAX_RPM ?? DEFAULT_TMS_MAX_RPM),
    DEFAULT_TMS_MAX_RPM
  );
  const maxRetries = Number(overrides.maxRetries ?? env.TMS_MAX_RETRIES ?? 3);

  return {
    baseUrl,
    apiKey,
    timeoutMs,
    maxRequestsPerMinute,
    maxRetries,
    perPage: DEFAULT_TMS_PER_PAGE,
    isConfigured: Boolean(baseUrl && apiKey),
    hasBaseUrl: Boolean(baseUrl),
  };
}
