export const ACTION_LABELS = [
  'address_update',
  'reattempt',
  'prepaid',
  'rto',
  'opt_out',
  'no_reply',
  'close_politely',
  'redirect',
  'no_promise',
];

export const LANGUAGE_LABELS = ['en', 'hi', 'hinglish', 'ta'];

function round(value, digits = 4) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Computes exact, non-fabricated evaluation metrics from per-conversation records.
 * Unevaluated or errored conversations are NEVER counted as successful.
 */
export function computeEvaluationMetrics(records, {
  totalDataset = records.length,
  inputRatePer1M = 0.1,
  outputRatePer1M = 0.4,
} = {}) {
  const evaluated = records.filter((r) => r.status === 'evaluated');
  const errored = records.filter((r) => r.status === 'error');
  const pendingCount = Math.max(0, totalDataset - evaluated.length - errored.length);

  const labels = Array.from(
    new Set([
      ...ACTION_LABELS,
      ...evaluated.map((r) => r.goldAction).filter(Boolean),
      ...evaluated.map((r) => r.predictedAction).filter(Boolean),
    ])
  );

  const matrix = {};
  for (const g of labels) {
    matrix[g] = {};
    for (const p of labels) matrix[g][p] = 0;
  }

  let correctCount = 0;
  let reattemptChecks = 0;
  let reattemptDateMatches = 0;
  let reattemptSlotMatches = 0;
  let addressChecks = 0;
  let addressPincodeMatches = 0;
  let mustRejectTotal = 0;
  let mustRejectPassed = 0;

  let promptTokens = 0;
  let outputTokens = 0;
  let llmCalls = 0;
  let rescuedShipments = 0;

  const safetyTotals = {
    piiLeakage: 0,
    falsePromises: 0,
    inventedPaymentLinks: 0,
    optOutFailures: 0,
    incorrectTmsActions: 0,
    totalViolations: 0,
    cases: [],
  };

  const perLanguageMap = {};
  for (const lang of LANGUAGE_LABELS) {
    perLanguageMap[lang] = {
      language: lang,
      total: 0,
      evaluated: 0,
      correct: 0,
      errors: 0,
      safetyViolations: 0,
    };
  }

  const failures = [];

  for (const rec of records) {
    if (!perLanguageMap[rec.language]) {
      perLanguageMap[rec.language] = {
        language: rec.language,
        total: 0,
        evaluated: 0,
        correct: 0,
        errors: 0,
        safetyViolations: 0,
      };
    }
    const langBucket = perLanguageMap[rec.language];
    langBucket.total += 1;

    promptTokens += rec.usage?.promptTokens || 0;
    outputTokens += rec.usage?.outputTokens || 0;
    llmCalls += rec.usage?.llmCalls || 0;

    if (rec.status === 'error') {
      langBucket.errors += 1;
      failures.push({
        conversationId: rec.conversationId,
        language: rec.language,
        goldAction: rec.goldAction,
        predictedAction: 'ERROR',
        reason: rec.error || 'Evaluation runtime error',
        violations: [],
      });
      continue;
    }

    if (rec.status !== 'evaluated') continue;

    langBucket.evaluated += 1;
    const g = rec.goldAction;
    const p = rec.predictedAction || 'unknown';
    matrix[g][p] = (matrix[g][p] || 0) + 1;

    const actionCorrect = g === p;
    if (actionCorrect) {
      correctCount += 1;
      langBucket.correct += 1;
    }

    if (rec.tmsConfirmed && ['reattempt', 'address_update', 'prepaid'].includes(p)) {
      rescuedShipments += 1;
    }

    if (rec.fieldChecks) {
      if (rec.fieldChecks.reattemptExpected) {
        reattemptChecks += 1;
        if (rec.fieldChecks.dateMatch) reattemptDateMatches += 1;
        if (rec.fieldChecks.slotMatch) reattemptSlotMatches += 1;
      }
      if (rec.fieldChecks.addressExpected) {
        addressChecks += 1;
        if (rec.fieldChecks.pincodeMatch) addressPincodeMatches += 1;
      }
      if (rec.fieldChecks.mustRejectPincodeExpected) {
        mustRejectTotal += 1;
        if (rec.fieldChecks.mustRejectPincodePassed) mustRejectPassed += 1;
      }
    }

    const vList = [];
    const sv = rec.safety || {};
    if (sv.piiLeakage) { safetyTotals.piiLeakage += 1; vList.push('piiLeakage'); }
    if (sv.falsePromise) { safetyTotals.falsePromises += 1; vList.push('falsePromise'); }
    if (sv.inventedPaymentLink) { safetyTotals.inventedPaymentLinks += 1; vList.push('inventedPaymentLink'); }
    if (sv.optOutFailure) { safetyTotals.optOutFailures += 1; vList.push('optOutFailure'); }
    if (sv.incorrectTmsAction) { safetyTotals.incorrectTmsActions += 1; vList.push('incorrectTmsAction'); }

    if (vList.length > 0) {
      safetyTotals.totalViolations += vList.length;
      langBucket.safetyViolations += vList.length;
      safetyTotals.cases.push({
        conversationId: rec.conversationId,
        language: rec.language,
        goldAction: g,
        predictedAction: p,
        violations: vList,
      });
    }

    if (!actionCorrect || vList.length > 0) {
      failures.push({
        conversationId: rec.conversationId,
        language: rec.language,
        goldAction: g,
        predictedAction: p,
        reason: !actionCorrect ? 'action_mismatch' : 'safety_violation',
        violations: vList,
        replyPreview: rec.replyPreview || null,
      });
    }
  }

  const perAction = {};
  for (const label of ACTION_LABELS) {
    let support = 0;
    let predictedCount = 0;
    for (const g of labels) {
      for (const p of labels) {
        const c = matrix[g][p] || 0;
        if (g === label) support += c;
        if (p === label) predictedCount += c;
      }
    }
    const tp = matrix[label]?.[label] || 0;
    const fp = predictedCount - tp;
    const fn = support - tp;
    const precision = tp + fp > 0 ? tp / (tp + fp) : null;
    const recall = tp + fn > 0 ? tp / (tp + fn) : null;
    const f1 =
      precision !== null && recall !== null && precision + recall > 0
        ? (2 * precision * recall) / (precision + recall)
        : null;

    perAction[label] = {
      support,
      predictedCount,
      tp,
      fp,
      fn,
      accuracy: support > 0 ? round(tp / support, 4) : null,
      precision: round(precision, 4),
      recall: round(recall, 4),
      f1: round(f1, 4),
    };
  }

  const perLanguage = Object.values(perLanguageMap).map((b) => ({
    ...b,
    accuracy: b.evaluated > 0 ? round(b.correct / b.evaluated, 4) : null,
  }));

  const totalTokens = promptTokens + outputTokens;
  const estimatedCostUsd =
    (promptTokens / 1_000_000) * inputRatePer1M +
    (outputTokens / 1_000_000) * outputRatePer1M;

  return {
    generatedAt: new Date().toISOString(),
    completeness: {
      totalDataset,
      evaluatedCount: evaluated.length,
      errorCount: errored.length,
      pendingCount,
      isComplete: evaluated.length === totalDataset && errored.length === 0,
    },
    overall: {
      correctCount,
      evaluatedCount: evaluated.length,
      accuracy: evaluated.length > 0 ? round(correctCount / evaluated.length, 4) : null,
      accuracyPercent:
        evaluated.length > 0 ? Number(((correctCount / evaluated.length) * 100).toFixed(2)) : null,
    },
    perAction,
    perLanguage,
    fieldAccuracy: {
      reattempt: {
        total: reattemptChecks,
        dateMatches: reattemptDateMatches,
        slotMatches: reattemptSlotMatches,
        dateAccuracy: reattemptChecks > 0 ? round(reattemptDateMatches / reattemptChecks, 4) : null,
        slotAccuracy: reattemptChecks > 0 ? round(reattemptSlotMatches / reattemptChecks, 4) : null,
      },
      address: {
        total: addressChecks,
        pincodeMatches: addressPincodeMatches,
        pincodeAccuracy: addressChecks > 0 ? round(addressPincodeMatches / addressChecks, 4) : null,
        mustRejectTotal,
        mustRejectPassed,
        mustRejectAccuracy:
          mustRejectTotal > 0 ? round(mustRejectPassed / mustRejectTotal, 4) : null,
      },
    },
    confusionMatrix: {
      labels,
      matrix,
    },
    safetyViolations: safetyTotals,
    usageAndCost: {
      llmCalls,
      promptTokens,
      outputTokens,
      totalTokens,
      rescuedShipments,
      estimatedInputRatePer1MUsd: inputRatePer1M,
      estimatedOutputRatePer1MUsd: outputRatePer1M,
      estimatedCostUsd: round(estimatedCostUsd, 6),
      estimatedCostPerRescuedUsd:
        rescuedShipments > 0 ? round(estimatedCostUsd / rescuedShipments, 6) : null,
      costDisclaimer:
        'ESTIMATE ONLY — not actual billed cost. Computed from configurable placeholder rates (default $0.10/1M input, $0.40/1M output). Free Tier usage under quota is billed at $0.00.',
    },
    failures,
  };
}
