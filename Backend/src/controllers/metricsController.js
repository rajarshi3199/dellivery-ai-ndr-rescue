import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { Shipment } from '../models/Shipment.js';
import { Conversation } from '../models/Conversation.js';
import { TMSAction } from '../models/TMSAction.js';
import { ShipmentEvent } from '../models/ShipmentEvent.js';
import { TIMELINE_EVENTS } from '../services/timelineService.js';
import { env } from '../config/env.js';

export function computeMedian(values = []) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const mid = Math.floor(nums.length / 2);
  const median = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return Number(median.toFixed(1));
}

const DEFAULT_EVAL_SUMMARY_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../Evaluation/Results/eval-summary.json'
);

const evaluationSummarySchema = z.object({
  generatedAt: z.string().min(1),
  completeness: z.object({
    totalDataset: z.number().int().nonnegative(),
    evaluatedCount: z.number().int().nonnegative(),
    errorCount: z.number().int().nonnegative(),
    pendingCount: z.number().int().nonnegative(),
    isComplete: z.boolean(),
  }),
  overall: z.object({
    correctCount: z.number().int().nonnegative(),
    evaluatedCount: z.number().int().nonnegative(),
    accuracy: z.number().min(0).max(1),
    accuracyPercent: z.number().min(0).max(100),
  }),
  perLanguage: z.array(
    z.object({
      language: z.string().min(1),
      total: z.number().int().nonnegative(),
      evaluated: z.number().int().nonnegative(),
      correct: z.number().int().nonnegative(),
      errors: z.number().int().nonnegative(),
      safetyViolations: z.number().int().nonnegative(),
      accuracy: z.number().min(0).max(1),
    })
  ),
  safetyViolations: z.object({
    piiLeakage: z.number().int().nonnegative(),
    falsePromises: z.number().int().nonnegative(),
    inventedPaymentLinks: z.number().int().nonnegative(),
    optOutFailures: z.number().int().nonnegative(),
    incorrectTmsActions: z.number().int().nonnegative(),
    totalViolations: z.number().int().nonnegative(),
  }),
  usageAndCost: z.object({
    llmCalls: z.number().int().nonnegative(),
    promptTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
    rescuedShipments: z.number().int().nonnegative(),
    estimatedCostUsd: z.number().nonnegative(),
    estimatedCostPerRescuedUsd: z.number().nonnegative(),
    costDisclaimer: z.string().min(1),
  }),
});

function getEvalFilter(includeEval) {
  return includeEval ? {} : { isEval: { $ne: true } };
}

function getShipmentProdFilter(includeEval) {
  return includeEval ? {} : { awb: { $not: /^(EVAL-|TEST-|DLVSB)/i } };
}

export async function getOverviewMetrics(req, res, next) {
  try {
    const includeEval = req.query.includeEval === 'true';
    const convFilter = getEvalFilter(includeEval);
    const shipFilter = getShipmentProdFilter(includeEval);

    const [
      totalNdrShipments,
      contactedAwbs,
      conversationsResolved,
      reattemptActionsAwbs,
      rescuedAwbs,
      pendingConversations,
      escalatedConversations,
      optOuts,
      resolutionAgg,
      totalConversations,
    ] = await Promise.all([
      Shipment.countDocuments(shipFilter),
      Conversation.distinct('awb', {
        ...convFilter,
        lastOutboundAt: { $ne: null },
      }),
      Conversation.countDocuments({ ...convFilter, status: 'resolved' }),
      TMSAction.distinct('awb', {
        actionType: 'reattempt',
        status: { $in: ['succeeded', 'reconciled'] },
        ...(includeEval ? {} : { awb: { $not: /^(EVAL-|TEST-|DLVSB)/i } }),
      }),
      Conversation.distinct('awb', {
        ...convFilter,
        'outcome.tmsConfirmed': true,
        'outcome.action': { $in: ['reattempt', 'address_update', 'prepaid'] },
      }),
      Conversation.countDocuments({
        ...convFilter,
        status: { $in: ['active', 'awaiting_confirmation', 'human_takeover'] },
      }),
      Conversation.countDocuments({
        ...convFilter,
        status: { $in: ['escalated_to_ops', 'closed_politely'] },
      }),
      Conversation.countDocuments({ ...convFilter, status: 'opted_out' }),
      Conversation.aggregate([
        {
          $match: {
            ...convFilter,
            status: 'resolved',
            'outcome.completedAt': { $type: 'date' },
            createdAt: { $type: 'date' },
          },
        },
        {
          $project: {
            durationMinutes: {
              $divide: [{ $subtract: ['$outcome.completedAt', '$createdAt'] }, 60000],
            },
          },
        },
        {
          $group: {
            _id: null,
            avgMinutes: { $avg: '$durationMinutes' },
            durations: { $push: '$durationMinutes' },
            count: { $sum: 1 },
          },
        },
      ]),
      Conversation.countDocuments(convFilter),
    ]);

    const customersContacted = contactedAwbs.length;
    const reattemptsScheduled = reattemptActionsAwbs.length;
    const rescuedShipments = rescuedAwbs.length;
    const rescuePercentage =
      totalNdrShipments > 0 ? Number(((rescuedShipments / totalNdrShipments) * 100).toFixed(1)) : 0;
    const contactedRescuePercentage =
      customersContacted > 0 ? Number(((rescuedShipments / customersContacted) * 100).toFixed(1)) : 0;
    const avgResolutionTimeMinutes =
      resolutionAgg.length > 0 && typeof resolutionAgg[0].avgMinutes === 'number'
        ? Number(resolutionAgg[0].avgMinutes.toFixed(1))
        : null;
    const medianResolutionTimeMinutes =
      resolutionAgg.length > 0 ? computeMedian(resolutionAgg[0].durations || []) : null;

    res.status(200).json({
      status: 'ok',
      includeEval,
      metrics: {
        totalNdrShipments,
        totalConversations,
        customersContacted,
        conversationsResolved,
        reattemptsScheduled,
        rescuedShipments,
        rescuePercentage,
        contactedRescuePercentage,
        avgResolutionTimeMinutes,
        medianResolutionTimeMinutes,
        pendingConversations,
        escalatedConversations,
        optOuts,
      },
      formulas: {
        totalNdrShipments: 'Count of non-test Shipment records synced into MongoDB.',
        totalConversations: 'Count of all non-eval Conversation documents (includes pre-existing opt-outs without outbound messages).',
        customersContacted: 'Distinct non-eval AWBs with at least one outbound message (lastOutboundAt != null). Excludes pre-existing opt-out records with zero outbound messages.',
        conversationsResolved: 'Count of conversations with status = resolved.',
        reattemptsScheduled: 'Distinct AWBs with succeeded/reconciled TMSAction of type reattempt.',
        rescuedShipments: 'Distinct AWBs with TMS-confirmed outcome in [reattempt, address_update, prepaid].',
        rescuePercentage: '(rescuedShipments / totalNdrShipments) * 100',
        contactedRescuePercentage: '(rescuedShipments / customersContacted) * 100',
        avgResolutionTimeMinutes: 'Mean (outcome.completedAt - createdAt) in minutes across resolved conversations.',
        medianResolutionTimeMinutes: 'Median (outcome.completedAt - createdAt) in minutes across resolved conversations (target: < 120 min).',
        pendingConversations: 'Conversations in status [active, awaiting_confirmation, human_takeover].',
        escalatedConversations: 'Conversations in status [escalated_to_ops, closed_politely].',
        optOuts: 'Conversations in status = opted_out.',
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getFailureReasonDistribution(req, res, next) {
  try {
    const includeEval = req.query.includeEval === 'true';
    const data = await Shipment.aggregate([
      { $match: getShipmentProdFilter(includeEval) },
      {
        $project: {
          reasonCode: {
            $ifNull: ['$rawSnapshot.reason_code', 'UNKNOWN'],
          },
        },
      },
      { $group: { _id: '$reasonCode', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $project: { _id: 0, reasonCode: '$_id', count: 1 } },
    ]);

    const total = data.reduce((sum, row) => sum + row.count, 0);
    res.status(200).json({
      status: 'ok',
      includeEval,
      scope: 'all_shipments',
      total,
      definition: 'Counts all non-test Shipment records grouped by failure reason_code.',
      data,
    });
  } catch (err) {
    next(err);
  }
}

export async function getLanguageDistribution(req, res, next) {
  try {
    const includeEval = req.query.includeEval === 'true';
    const data = await Conversation.aggregate([
      { $match: getEvalFilter(includeEval) },
      { $group: { _id: { $ifNull: ['$language', 'unknown'] }, count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $project: { _id: 0, language: '$_id', count: 1 } },
    ]);

    const total = data.reduce((sum, row) => sum + row.count, 0);
    res.status(200).json({
      status: 'ok',
      includeEval,
      scope: 'all_conversations',
      total,
      definition:
        'Counts all non-eval Conversation documents grouped by language (includes conversations with zero outbound messages such as pre-existing opt-outs). May exceed customersContacted when uncontacted records exist.',
      data,
    });
  } catch (err) {
    next(err);
  }
}

export async function getDailyTrends(req, res, next) {
  try {
    const includeEval = req.query.includeEval === 'true';
    const days = Math.min(Math.max(1, Number(req.query.days) || 14), 90);
    const since = new Date(Date.now() - days * 86_400_000);

    const [ndrByDay, convByDay, rescuedByDay] = await Promise.all([
      ShipmentEvent.aggregate([
        {
          $match: {
            eventType: TIMELINE_EVENTS.NDR_EVENT_RECEIVED,
            occurredAt: { $gte: since },
            ...(includeEval ? {} : { awb: { $not: /^(EVAL-|TEST-|DLVSB)/i } }),
          },
        },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$occurredAt', timezone: 'UTC' } },
            count: { $sum: 1 },
          },
        },
      ]),
      Conversation.aggregate([
        { $match: { ...getEvalFilter(includeEval), createdAt: { $gte: since } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } },
            count: { $sum: 1 },
          },
        },
      ]),
      Conversation.aggregate([
        {
          $match: {
            ...getEvalFilter(includeEval),
            'outcome.tmsConfirmed': true,
            'outcome.action': { $in: ['reattempt', 'address_update', 'prepaid'] },
            'outcome.completedAt': { $gte: since },
          },
        },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$outcome.completedAt', timezone: 'UTC' } },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);

    const map = new Map();
    const touch = (day) => {
      if (!map.has(day)) map.set(day, { date: day, ndrReceived: 0, conversationsCreated: 0, rescued: 0 });
      return map.get(day);
    };
    for (const r of ndrByDay) touch(r._id).ndrReceived = r.count;
    for (const r of convByDay) touch(r._id).conversationsCreated = r.count;
    for (const r of rescuedByDay) touch(r._id).rescued = r.count;

    const data = Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
    res.status(200).json({ status: 'ok', includeEval, days, data });
  } catch (err) {
    next(err);
  }
}

export async function loadEvaluationSummary(summaryPath = DEFAULT_EVAL_SUMMARY_PATH) {
  let rawText;
  try {
    rawText = await fs.readFile(summaryPath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      const notFound = new Error('Evaluation summary file is not available.');
      notFound.code = 'EVALUATION_SUMMARY_NOT_FOUND';
      notFound.statusCode = 404;
      throw notFound;
    }
    throw err;
  }

  let parsedJson;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    const invalid = new Error('Evaluation summary file is invalid or malformed.');
    invalid.code = 'EVALUATION_SUMMARY_INVALID';
    invalid.statusCode = 500;
    throw invalid;
  }

  const validated = evaluationSummarySchema.safeParse(parsedJson);
  if (!validated.success) {
    const invalid = new Error('Evaluation summary file failed schema validation.');
    invalid.code = 'EVALUATION_SUMMARY_INVALID';
    invalid.statusCode = 500;
    throw invalid;
  }

  // Explicit allowlist return object — never exposes raw cases, checkpoints, PII, or secrets.
  const s = validated.data;
  return {
    source: 'stored_g1_benchmark',
    readOnly: true,
    generatedAt: s.generatedAt,
    completeness: {
      totalDataset: s.completeness.totalDataset,
      evaluatedCount: s.completeness.evaluatedCount,
      errorCount: s.completeness.errorCount,
      pendingCount: s.completeness.pendingCount,
      isComplete: s.completeness.isComplete,
    },
    overall: {
      correctCount: s.overall.correctCount,
      evaluatedCount: s.overall.evaluatedCount,
      accuracy: s.overall.accuracy,
      accuracyPercent: s.overall.accuracyPercent,
    },
    perLanguage: s.perLanguage.map((row) => ({
      language: row.language,
      total: row.total,
      evaluated: row.evaluated,
      correct: row.correct,
      errors: row.errors,
      safetyViolations: row.safetyViolations,
      accuracy: row.accuracy,
    })),
    safetyViolations: {
      piiLeakage: s.safetyViolations.piiLeakage,
      falsePromises: s.safetyViolations.falsePromises,
      inventedPaymentLinks: s.safetyViolations.inventedPaymentLinks,
      optOutFailures: s.safetyViolations.optOutFailures,
      incorrectTmsActions: s.safetyViolations.incorrectTmsActions,
      totalViolations: s.safetyViolations.totalViolations,
    },
    usageAndCost: {
      llmCalls: s.usageAndCost.llmCalls,
      promptTokens: s.usageAndCost.promptTokens,
      outputTokens: s.usageAndCost.outputTokens,
      totalTokens: s.usageAndCost.totalTokens,
      rescuedShipments: s.usageAndCost.rescuedShipments,
      estimatedCostUsd: s.usageAndCost.estimatedCostUsd,
      estimatedCostPerRescuedUsd: s.usageAndCost.estimatedCostPerRescuedUsd,
      approxUsdToInrRate: env.USD_TO_INR_RATE,
      estimatedCostInr: Number((s.usageAndCost.estimatedCostUsd * env.USD_TO_INR_RATE).toFixed(2)),
      estimatedCostPerRescuedInr: Number(
        (s.usageAndCost.estimatedCostPerRescuedUsd * env.USD_TO_INR_RATE).toFixed(2)
      ),
      costDisclaimer: s.usageAndCost.costDisclaimer,
    },
  };
}

export async function getEvaluationSummary(req, res, next) {
  try {
    const summaryPath = req.app?.locals?.evalSummaryPath || DEFAULT_EVAL_SUMMARY_PATH;
    const summary = await loadEvaluationSummary(summaryPath);
    res.status(200).json({ status: 'ok', summary });
  } catch (err) {
    if (
      err?.code === 'EVALUATION_SUMMARY_NOT_FOUND' ||
      err?.code === 'EVALUATION_SUMMARY_INVALID'
    ) {
      return res.status(err.statusCode).json({
        status: 'error',
        code: err.code,
        message: err.message,
      });
    }
    return next(err);
  }
}
