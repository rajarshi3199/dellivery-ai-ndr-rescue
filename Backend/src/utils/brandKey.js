/**
 * Canonical brand slug normalization shared conceptually with Frontend/src/utils/brandKey.js.
 * - Trims and lowercases.
 * - Collapses spaces/punctuation into single hyphens (preserving existing underscores).
 * - Trims leading/trailing hyphens.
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

/**
 * Valid brand keys must be non-empty and contain at least one alphanumeric character.
 * Rejects punctuation-only values like "!!!", "---", or "___".
 */
export function isValidBrandKey(key) {
  return typeof key === 'string' && key.length > 0 && /[a-z0-9]/.test(key) && /^[a-z0-9_-]+$/.test(key);
}
