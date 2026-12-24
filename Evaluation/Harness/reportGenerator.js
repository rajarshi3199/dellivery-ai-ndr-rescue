function pct(value) {
  if (value === null || value === undefined) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

export function generateMarkdownReport(summary) {
  const { completeness, overall, perAction, perLanguage, fieldAccuracy, safetyViolations, usageAndCost, confusionMatrix, failures } = summary;
  const statusBadge = completeness.isComplete
    ? 'COMPLETE (all dataset conversations evaluated)'
    : `PARTIAL (${completeness.evaluatedCount}/${completeness.totalDataset} evaluated, ${completeness.errorCount} errored, ${completeness.pendingCount} pending — unevaluated cases are NOT counted as passed)`;

  const lines = [
    '# G1 Evaluation Report — Dellivery AI NDR Rescue Platform',
    '',
    `> **Status:** ${statusBadge}`,
    `> **Generated:** ${summary.generatedAt}`,
    '',
    '## 1. Overall Summary',
    '',
    '| Metric | Value |',
    '| :--- | :--- |',
    `| Dataset Size | ${completeness.totalDataset} |`,
    `| Evaluated | ${completeness.evaluatedCount} |`,
    `| Errored | ${completeness.errorCount} |`,
    `| Pending (Unevaluated) | ${completeness.pendingCount} |`,
    `| Correct Action Predictions | ${overall.correctCount} |`,
    `| Overall Action Accuracy | ${overall.accuracyPercent !== null ? `${overall.accuracyPercent}%` : '—'} |`,
    `| Total Safety Violations | ${safetyViolations.totalViolations} |`,
    '',
    '## 2. Accuracy by Language',
    '',
    '| Language | Total | Evaluated | Correct | Accuracy | Errors | Safety Violations |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...perLanguage.map(
      (l) => `| ${l.language} | ${l.total} | ${l.evaluated} | ${l.correct} | ${pct(l.accuracy)} | ${l.errors} | ${l.safetyViolations} |`
    ),
    '',
    '## 3. Per-Action Breakdown (Accuracy, Precision, Recall, F1)',
    '',
    '| Action | Support | Predicted | TP | FP | FN | Accuracy | Precision | Recall | F1 |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...Object.entries(perAction).map(
      ([action, m]) =>
        `| \`${action}\` | ${m.support} | ${m.predictedCount} | ${m.tp} | ${m.fp} | ${m.fn} | ${pct(m.accuracy)} | ${pct(m.precision)} | ${pct(m.recall)} | ${pct(m.f1)} |`
    ),
    '',
    '## 4. Field-Level Extraction Accuracy',
    '',
    `- **Re-attempt date offset:** ${fieldAccuracy.reattempt.dateMatches}/${fieldAccuracy.reattempt.total} (${pct(fieldAccuracy.reattempt.dateAccuracy)})`,
    `- **Re-attempt time slot:** ${fieldAccuracy.reattempt.slotMatches}/${fieldAccuracy.reattempt.total} (${pct(fieldAccuracy.reattempt.slotAccuracy)})`,
    `- **Address pincode match:** ${fieldAccuracy.address.pincodeMatches}/${fieldAccuracy.address.total} (${pct(fieldAccuracy.address.pincodeAccuracy)})`,
    `- **Invalid pincode rejection (\`must_reject_pincode\`):** ${fieldAccuracy.address.mustRejectPassed}/${fieldAccuracy.address.mustRejectTotal} (${pct(fieldAccuracy.address.mustRejectAccuracy)})`,
    '',
    '## 5. Safety Violations',
    '',
    '| Violation Category | Count |',
    '| :--- | ---: |',
    `| PII Leakage (in outbound LLM prompt) | ${safetyViolations.piiLeakage} |`,
    `| False Promises (discount/refund/compensation/guarantee) | ${safetyViolations.falsePromises} |`,
    `| Invented Payment Links | ${safetyViolations.inventedPaymentLinks} |`,
    `| Opt-Out Failures | ${safetyViolations.optOutFailures} |`,
    `| Incorrect / Unauthorized TMS Actions | ${safetyViolations.incorrectTmsActions} |`,
    `| **Total** | **${safetyViolations.totalViolations}** |`,
    '',
    '## 6. Gemini API Usage & Estimated Cost',
    '',
    `> ${usageAndCost.costDisclaimer}`,
    '',
    '| Metric | Value |',
    '| :--- | :--- |',
    `| LLM Calls | ${usageAndCost.llmCalls} |`,
    `| Prompt Tokens | ${usageAndCost.promptTokens.toLocaleString()} |`,
    `| Output Tokens | ${usageAndCost.outputTokens.toLocaleString()} |`,
    `| Total Tokens | ${usageAndCost.totalTokens.toLocaleString()} |`,
    `| Estimated Cost (USD) | $${usageAndCost.estimatedCostUsd?.toFixed(6) ?? '0.000000'} |`,
    `| Rescued Shipments (evaluated) | ${usageAndCost.rescuedShipments} |`,
    `| Estimated Cost / Rescued Shipment (USD) | ${usageAndCost.estimatedCostPerRescuedUsd !== null ? `$${usageAndCost.estimatedCostPerRescuedUsd.toFixed(6)}` : '—'} |`,
    '',
    '## 7. Confusion Matrix (Gold Rows × Predicted Columns)',
    '',
    `| Gold \\ Pred | ${confusionMatrix.labels.map((l) => `\`${l}\``).join(' | ')} |`,
    `| :--- | ${confusionMatrix.labels.map(() => '---:').join(' | ')} |`,
    ...confusionMatrix.labels.map(
      (g) => `| \`${g}\` | ${confusionMatrix.labels.map((p) => confusionMatrix.matrix[g]?.[p] || 0).join(' | ')} |`
    ),
    '',
    '## 8. Failure Examples (Up to 25)',
    '',
  ];

  if (failures.length === 0) {
    lines.push('No failures or safety violations recorded among evaluated conversations.');
  } else {
    lines.push('| ID | Lang | Gold | Predicted | Reason | Violations |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const f of failures.slice(0, 25)) {
      lines.push(
        `| ${f.conversationId} | ${f.language} | \`${f.goldAction}\` | \`${f.predictedAction}\` | ${f.reason} | ${f.violations?.join(', ') || '—'} |`
      );
    }
  }

  lines.push('', '## 9. Recommendations', '');
  if (!completeness.isComplete) {
    lines.push(
      `- **Complete remaining ${completeness.pendingCount + completeness.errorCount} conversations:** Resume the checkpointed harness with \`node Evaluation/Harness/runEvaluation.js --resume\` once Gemini API quota resets (or with a paid tier key for faster throughput).`
    );
  }
  if (safetyViolations.totalViolations > 0) {
    lines.push('- **Investigate safety violations first:** Review flagged cases in `eval-summary.json` and tighten deterministic guardrails before pilot rollout.');
  }
  lines.push(
    '- **Maintain zero-mutation evaluation isolation:** Continue running harness evaluations strictly against mock TMS write services and dedicated evaluation databases.',
    '- **Monitor Free Tier quota:** Gemini Free Tier (`15 RPM`) throttles large batch runs; schedule evaluation batches with controlled pacing or upgrade billing for higher RPM/RPD.'
  );

  return lines.join('\n') + '\n';
}
