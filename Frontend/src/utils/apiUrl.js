/**
 * Normalizes VITE_API_BASE_URL so every API request consistently targets the /api prefix,
 * whether the env var omits "/api", includes trailing slashes, or is unset (local Vite proxy).
 */
export function resolveApiBaseUrl(rawUrl) {
  const cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) return '/api';
  if (/\/api$/i.test(cleaned)) return cleaned;
  return `${cleaned}/api`;
}
