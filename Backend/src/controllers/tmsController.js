import mongoose from 'mongoose';
import { z } from 'zod';
import { defaultTmsClient } from '../integrations/tms/tmsClient.js';
import { defaultNdrPollingService } from '../services/ndrPollingService.js';
import { defaultShipmentService } from '../services/shipmentService.js';
import { TMSAction } from '../models/TMSAction.js';
import { getDatabaseState } from '../config/database.js';
import { TmsValidationError } from '../integrations/tms/tmsErrors.js';

const syncQuerySchema = z.object({
  status: z.enum(['open', 'closed']).default('open'),
  resume: z.boolean().optional().default(true),
  startPage: z.number().int().positive().optional(),
  maxPages: z.number().int().positive().max(200).optional(),
  background: z.boolean().optional().default(true),
});

export async function getTmsHealth(_req, res, next) {
  try {
    const dbState = getDatabaseState();
    const pollStates = dbState === 'connected' ? await defaultNdrPollingService.getPollStates() : [];
    res.status(200).json({
      status: 'ok',
      tms: defaultTmsClient.getStatus(),
      database: { state: dbState },
      pollStates,
    });
  } catch (err) {
    next(err);
  }
}

export async function syncTmsNdr(req, res, next) {
  try {
    const parsed = syncQuerySchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new TmsValidationError('Invalid sync parameters.', {
        meta: parsed.error.flatten().fieldErrors,
      });
    }

    if (parsed.data.background) {
      const job = await defaultNdrPollingService.startBackgroundSync({
        status: parsed.data.status,
        resume: parsed.data.resume,
        startPage: parsed.data.startPage ?? null,
        maxPages: parsed.data.maxPages ?? null,
      });

      return res.status(202).json({
        status: 'accepted',
        ...job,
      });
    }

    const result = await defaultNdrPollingService.syncNdrEvents({
      status: parsed.data.status,
      resume: parsed.data.resume,
      startPage: parsed.data.startPage ?? null,
      maxPages: parsed.data.maxPages ?? null,
    });

    return res.status(200).json({
      status: 'ok',
      ...result,
    });
  } catch (err) {
    next(err);
  }
}

export async function getTmsSyncStatus(req, res, next) {
  try {
    const status = req.query.status === 'closed' ? 'closed' : 'open';
    const progress = await defaultNdrPollingService.getSyncStatus(status);
    res.status(200).json({
      status: 'ok',
      progress,
    });
  } catch (err) {
    next(err);
  }
}

const reconcileSchema = z.object({
  markAs: z.enum(['reconciled', 'failed']).optional(),
  notes: z.string().trim().max(500).optional(),
});

export async function listTmsActions(req, res, next) {
  try {
    const filter = {};
    if (req.query.awb) filter.awb = String(req.query.awb).trim();
    if (req.query.status) filter.status = String(req.query.status).trim();
    const limit = Math.min(Math.max(1, Number(req.query.limit) || 50), 200);
    const items = await TMSAction.find(filter)
      .select('awb actionType idempotencyKey status responseStatus attemptCount lastAttemptAt lastError reconciliation createdAt updatedAt')
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean();
    res.status(200).json({ status: 'ok', data: items });
  } catch (err) {
    next(err);
  }
}

export async function reconcileTmsAction(req, res, next) {
  try {
    const id = String(req.params.id || '').trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new TmsValidationError('Invalid TMS action ID.');
    }
    const parsed = reconcileSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new TmsValidationError('Invalid reconciliation payload.', {
        meta: parsed.error.flatten().fieldErrors,
      });
    }

    const existing = await TMSAction.findById(id).select('status awb actionType').lean();
    if (!existing) {
      return res.status(404).json({
        status: 'error',
        code: 'TMS_ACTION_NOT_FOUND',
        message: 'TMS action not found.',
      });
    }

    if (existing.status !== 'ambiguous') {
      return res.status(409).json({
        status: 'error',
        code: 'ACTION_NOT_AMBIGUOUS',
        message: `Action is already "${existing.status}" and cannot be reconciled again.`,
      });
    }

    const operatorId = req.operator?.id || 'operator';
    const noteText = parsed.data.notes
      ? `[${operatorId}] ${parsed.data.notes}`
      : `[${operatorId}] Reconciled read-only via GET /v1/shipments/${existing.awb}`;

    const result = await defaultShipmentService.actionService.reconcileAmbiguousAction(id, {
      markAs: parsed.data.markAs || null,
      notes: noteText,
    });

    res.status(200).json({
      status: 'ok',
      data: {
        action: result.action,
        timelineCount: result.timelineCount,
      },
    });
  } catch (err) {
    next(err);
  }
}
