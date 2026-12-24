import crypto from 'node:crypto';

const SENSITIVE_KEY_PATTERN =
  /(name|phone|mobile|email|address|line1|line2|landmark|customer|contact|token|api[-_]?key|authorization|secret|password)/i;

export function maskString(value) {
  if (typeof value !== 'string') return value;
  if (value.length <= 2) return '***';
  if (value.includes('@')) {
    const [local, domain] = value.split('@');
    return `${local.slice(0, 1)}***@${domain}`;
  }
  const digits = value.replace(/\D/g, '');
  if (digits.length >= 8 && digits.length <= 15 && /^[+\d\s()-]+$/.test(value)) {
    return `${'*'.repeat(Math.max(value.length - 4, 4))}${value.slice(-4)}`;
  }
  return `${value.slice(0, 1)}***${value.slice(-1)}`;
}

export function maskPii(input, depth = 0) {
  if (depth > 6 || input === null || input === undefined) return input;
  if (Array.isArray(input)) {
    return input.map((item) => maskPii(item, depth + 1));
  }
  if (typeof input === 'object') {
    const out = {};
    for (const [key, value] of Object.entries(input)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        if (value && typeof value === 'object') {
          out[key] = maskPii(value, depth + 1);
        } else {
          out[key] = typeof value === 'string' ? maskString(value) : '[REDACTED]';
        }
      } else {
        out[key] = maskPii(value, depth + 1);
      }
    }
    return out;
  }
  return input;
}

export function summarizeShape(input, depth = 0) {
  if (depth > 4) return typeof input;
  if (input === null) return 'null';
  if (Array.isArray(input)) {
    return {
      type: 'array',
      length: input.length,
      sampleItemKeys:
        input.length > 0 && input[0] && typeof input[0] === 'object' && !Array.isArray(input[0])
          ? Object.keys(input[0]).sort()
          : [],
    };
  }
  if (typeof input === 'object') {
    const shape = {};
    for (const [key, value] of Object.entries(input)) {
      if (value && typeof value === 'object') {
        shape[key] = summarizeShape(value, depth + 1);
      } else {
        shape[key] = value === null ? 'null' : typeof value;
      }
    }
    return shape;
  }
  return typeof input;
}

export function hashIdentifier(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 16);
}
