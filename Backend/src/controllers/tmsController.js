import { z } from 'zod';
import { defaultTmsClient } from '../integrations/tms/tmsClient.js';
import { defaultNdrPollingService } from '../services/ndrPollingService.js';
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
