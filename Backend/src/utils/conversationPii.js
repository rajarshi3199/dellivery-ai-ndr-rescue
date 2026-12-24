import { env } from '../config/env.js';

const PHONE_REGEX = /(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g;
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const SECRET_TOKEN_REGEX = /\b(?:tms_[a-zA-Z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|Bearer\s+[A-Za-z0-9._-]{12,})\b/gi;

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips known configured secrets and common API token formats from any text
 * before sending to LLMs, writing logs, or returning error responses.
 */
export function redactSecrets(text) {
  if (typeof text !== 'string') return '';
  let out = text.replace(SECRET_TOKEN_REGEX, '[REDACTED_TOKEN]');
  for (const secret of [env.TMS_API_KEY, env.LLM_API_KEY, env.OPERATOR_API_KEY]) {
    if (secret && secret.trim().length >= 8) {
      out = out.replaceAll(secret.trim(), '[REDACTED_SECRET]');
    }
  }
  return out;
}

/**
 * Redacts customer PII AND secret tokens from text sent to external LLM providers
 * while preserving non-identifying delivery resolution details (city, pincode, address).
 */
export function redactTextForLlm(text, knownPii = {}) {
  if (typeof text !== 'string') return '';
  let out = redactSecrets(text);

  if (knownPii.email) {
    out = out.replace(new RegExp(escapeRegex(knownPii.email), 'gi'), '[EMAIL]');
  }
  out = out.replace(EMAIL_REGEX, '[EMAIL]');

  if (knownPii.phone) {
    const cleanPhone = String(knownPii.phone).replace(/\D/g, '');
    if (cleanPhone.length >= 8) {
      out = out.replace(new RegExp(escapeRegex(String(knownPii.phone)), 'g'), '[PHONE]');
      if (cleanPhone.length === 10) {
        out = out.replace(new RegExp(cleanPhone, 'g'), '[PHONE]');
      }
    }
  }
  out = out.replace(PHONE_REGEX, '[PHONE]');

  if (knownPii.name && String(knownPii.name).trim().length >= 2) {
    out = out.replace(new RegExp(`\\b${escapeRegex(String(knownPii.name).trim())}\\b`, 'gi'), '[CUSTOMER_NAME]');
  }

  return out;
}

export function sanitizeErrorMessage(text, knownPii = {}) {
  return redactTextForLlm(String(text || 'Request failed'), knownPii);
}

/**
 * Builds a PII-safe shipment context summary for LLM prompts.
 * Never sends phone, email, customer name, or existing street address line1 to the LLM.
 */
export function buildSafeLlmContext(context = {}) {
  return {
    brand: context.brand || 'Dellivery partner',
    reason_code: context.reasonCode || 'DELIVERY_FAILED',
    city: context.city || null,
    payment_mode: context.paymentMode || 'COD',
    cod_amount: typeof context.codAmount === 'number' ? context.codAmount : null,
    attempt_no: typeof context.attemptNo === 'number' ? context.attemptNo : null,
    existing_pincode: context.existingPincode || null,
  };
}
