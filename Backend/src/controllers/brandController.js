import { z } from 'zod';
import { BrandConfig } from '../models/BrandConfig.js';
import { TmsValidationError } from '../integrations/tms/tmsErrors.js';
import { isValidBrandKey, normalizeBrandKey } from '../utils/brandKey.js';

const brandFieldsSchema = z
  .object({
    brandName: z.string().trim().min(1).max(120),
    defaultLanguage: z.enum(['en', 'hi', 'hinglish', 'ta']).default('en'),
    reminderDelayMinutes: z.coerce.number().int().min(5).max(240).default(30),
    escalationDelayMinutes: z.coerce.number().int().min(10).max(480).default(60),
    allowPrepaidSwitch: z.boolean().default(true),
    allowRtoConfirmation: z.boolean().default(true),
    supportContact: z.string().trim().max(120).optional().default(''),
  })
  .refine((data) => data.escalationDelayMinutes >= data.reminderDelayMinutes, {
    message: 'escalationDelayMinutes must be greater than or equal to reminderDelayMinutes.',
    path: ['escalationDelayMinutes'],
  });

const createBrandSchema = z
  .object({
    brandKey: z.string().trim().optional(),
    brandName: z.string().trim().min(1).max(120),
    defaultLanguage: z.enum(['en', 'hi', 'hinglish', 'ta']).default('en'),
    reminderDelayMinutes: z.coerce.number().int().min(5).max(240).default(30),
    escalationDelayMinutes: z.coerce.number().int().min(10).max(480).default(60),
    allowPrepaidSwitch: z.boolean().default(true),
    allowRtoConfirmation: z.boolean().default(true),
    supportContact: z.string().trim().max(120).optional().default(''),
  })
  .refine((data) => data.escalationDelayMinutes >= data.reminderDelayMinutes, {
    message: 'escalationDelayMinutes must be greater than or equal to reminderDelayMinutes.',
    path: ['escalationDelayMinutes'],
  });

export async function listBrands(_req, res, next) {
  try {
    const items = await BrandConfig.find({}).sort({ brandName: 1 }).lean();
    res.status(200).json({ status: 'ok', data: items });
  } catch (err) {
    next(err);
  }
}

export async function createBrand(req, res, next) {
  try {
    const parsed = createBrandSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new TmsValidationError('Invalid brand configuration.', {
        meta: parsed.error.flatten().fieldErrors,
      });
    }

    const { brandKey: rawKey, ...fields } = parsed.data;
    const brandKey = normalizeBrandKey(rawKey || fields.brandName);
    if (!isValidBrandKey(brandKey)) {
      throw new TmsValidationError(
        'Valid brandKey is required and must contain at least one letter or number.'
      );
    }

    const existing = await BrandConfig.findOne({ brandKey }).select('brandKey').lean();
    if (existing) {
      return res.status(409).json({
        status: 'error',
        code: 'BRAND_ALREADY_EXISTS',
        message: `Brand configuration with key "${brandKey}" already exists. Use Edit to update it.`,
      });
    }

    try {
      const created = await BrandConfig.create({
        brandKey,
        ...fields,
        noPromiseGuardrailEnabled: true,
        updatedBy: req.operator?.id || 'operator',
      });
      return res.status(201).json({ status: 'ok', data: created.toObject() });
    } catch (err) {
      if (err?.code === 11000) {
        return res.status(409).json({
          status: 'error',
          code: 'BRAND_ALREADY_EXISTS',
          message: `Brand configuration with key "${brandKey}" already exists. Use Edit to update it.`,
        });
      }
      throw err;
    }
  } catch (err) {
    return next(err);
  }
}

export async function upsertBrand(req, res, next) {
  try {
    const brandKey = normalizeBrandKey(String(req.params.brandKey || ''));
    if (!isValidBrandKey(brandKey)) {
      throw new TmsValidationError(
        'Valid brandKey is required and must contain at least one letter or number.'
      );
    }
    const parsed = brandFieldsSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new TmsValidationError('Invalid brand configuration.', {
        meta: parsed.error.flatten().fieldErrors,
      });
    }

    const updated = await BrandConfig.findOneAndUpdate(
      { brandKey },
      {
        $set: {
          ...parsed.data,
          updatedBy: req.operator?.id || 'operator',
        },
        $setOnInsert: {
          brandKey,
          noPromiseGuardrailEnabled: true,
        },
      },
      { upsert: true, returnDocument: 'after' }
    ).lean();

    res.status(200).json({ status: 'ok', data: updated });
  } catch (err) {
    next(err);
  }
}
