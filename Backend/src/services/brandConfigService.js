import { BrandConfig } from '../models/BrandConfig.js';
import { env } from '../config/env.js';
import { isValidBrandKey, normalizeBrandKey } from '../utils/brandKey.js';
import { parseExplicitLanguage } from '../agents/policyGuardrails.js';

export function buildEffectiveBrandConfig(doc = null, { brandKey = null, defaults = {} } = {}) {
  const defaultReminderMs =
    typeof defaults.reminderDelayMs === 'number' ? defaults.reminderDelayMs : env.REMINDER_DELAY_MS;
  const defaultEscalationMs =
    typeof defaults.escalationDelayMs === 'number' ? defaults.escalationDelayMs : env.ESCALATION_DELAY_MS;

  if (!doc) {
    return {
      configured: false,
      brandKey: brandKey || null,
      brandName: null,
      defaultLanguage: null,
      reminderDelayMinutes: Math.round(defaultReminderMs / 60_000),
      escalationDelayMinutes: Math.round(defaultEscalationMs / 60_000),
      reminderDelayMs: defaultReminderMs,
      escalationDelayMs: defaultEscalationMs,
      allowPrepaidSwitch: true,
      allowRtoConfirmation: true,
      noPromiseGuardrailEnabled: true,
      supportContact: '',
    };
  }

  return {
    configured: true,
    brandKey: doc.brandKey,
    brandName: doc.brandName,
    defaultLanguage: parseExplicitLanguage(doc.defaultLanguage),
    reminderDelayMinutes: doc.reminderDelayMinutes,
    escalationDelayMinutes: doc.escalationDelayMinutes,
    reminderDelayMs: doc.reminderDelayMinutes * 60_000,
    escalationDelayMs: doc.escalationDelayMinutes * 60_000,
    allowPrepaidSwitch: Boolean(doc.allowPrepaidSwitch),
    allowRtoConfirmation: Boolean(doc.allowRtoConfirmation),
    // Policy-locked: never allow brand config to disable the no-promise guardrail.
    noPromiseGuardrailEnabled: true,
    supportContact: doc.supportContact || '',
  };
}

/**
 * Loads the persisted BrandConfig for an existing shipment/conversation brand string.
 * Falls back safely to global defaults when no brand name or config exists.
 */
export async function getEffectiveBrandConfig(
  brandNameOrKey,
  { brandConfigModel = BrandConfig, defaults = {} } = {}
) {
  const key = normalizeBrandKey(brandNameOrKey || '');
  if (!isValidBrandKey(key)) {
    return buildEffectiveBrandConfig(null, { brandKey: null, defaults });
  }
  if (brandConfigModel === BrandConfig && brandConfigModel.db?.readyState !== 1) {
    return buildEffectiveBrandConfig(null, { brandKey: key, defaults });
  }
  const doc = await brandConfigModel.findOne({ brandKey: key }).lean();
  return buildEffectiveBrandConfig(doc, { brandKey: key, defaults });
}

export async function loadBrandConfigMap({ brandConfigModel = BrandConfig } = {}) {
  if (brandConfigModel === BrandConfig && brandConfigModel.db?.readyState !== 1) {
    return new Map();
  }
  const docs = await brandConfigModel.find({}).lean();
  const map = new Map();
  for (const doc of docs) {
    map.set(doc.brandKey, buildEffectiveBrandConfig(doc, { brandKey: doc.brandKey }));
  }
  return map;
}
