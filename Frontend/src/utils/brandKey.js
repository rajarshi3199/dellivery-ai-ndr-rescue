/**
 * Canonical brand slug normalization matching Backend/src/utils/brandKey.js.
 */
export function normalizeBrandKey(input) {
  if (typeof input !== 'string') return '';
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function isValidBrandKey(key) {
  return typeof key === 'string' && key.length > 0 && /[a-z0-9]/.test(key) && /^[a-z0-9_-]+$/.test(key);
}
