import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  getDailyTrendsMetrics,
  getEvaluationSummary,
  getFailureReasonMetrics,
  getLanguageMetrics,
  getOverviewMetrics,
  getVoiceCallStats,
} from '../services/platformApi.js';
import { extractApiError } from '../services/apiClient.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatIST, formatLanguageLabel, formatUTC, humanizeLabel } from '../utils/formatTime.js';

export default function AnalyticsPage() {
  const { promptSignIn, isDemoMode } = useAuth();
  const [includeEval, setIncludeEval] = useState(false);
  const [overview, setOverview] = useState(null);
  const [reasons, setReasons] = useState([]);
  const [languages, setLanguages] = useState([]);
  const [trends, setTrends] = useState([]);
  const [voiceStats, setVoiceStats] = useState(null);
  const [evalSummary, setEvalSummary] = useState(null);
  const [evalError, setEvalError] = useState('');
  const [evalLoading, setEvalLoading] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadEvalSummary = useCallback(async () => {
    setEvalLoading(true);
    try {
      const res = await getEvaluationSummary();
      setEvalSummary(res.summary || null);
      setEvalError('');
    } catch (err) {
      setEvalSummary(null);
      setEvalError(
        err?.response?.status === 404
          ? 'No stored G1 evaluation summary found.'
          : extractApiError(err)
      );
    } finally {
      setEvalLoading(false);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, fr, lg, tr, vc] = await Promise.all([
        getOverviewMetrics({ includeEval }),
        getFailureReasonMetrics({ includeEval }),
        getLanguageMetrics({ includeEval }),
        getDailyTrendsMetrics({ days: 14, includeEval }),
        isDemoMode ? getVoiceCallStats() : Promise.resolve(null),
      ]);
      setOverview(ov);
      setReasons(fr.data || []);
      setLanguages(lg.data || []);
      setTrends(tr.data || []);
      setVoiceStats(vc?.stats || null);
      setError('');
    } catch (err) {
      if (err?.response?.status === 401) promptSignIn('Sign in to view analytics.', err);
      setError(extractApiError(err));
    } finally {
      setLoading(false);
    }
  }, [includeEval, isDemoMode, promptSignIn]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    loadEvalSummary();
  }, [loadEvalSummary]);

  const handleRefreshAll = () => {
    load();
    loadEvalSummary();
  };

  const maxTrend = Math.max(1, ...trends.map((t) => Math.max(t.ndrReceived, t.conversationsCreated, t.rescued)));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Production Metrics &amp; Evaluation View</h2>
          <p className="text-xs text-slate-500">
            Test/eval records are excluded by default so production KPIs stay accurate.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={includeEval}
              onChange={(e) => setIncludeEval(e.target.checked)}
              className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
            />
            Include eval/test records
          </label>
          <button
            type="button"
            onClick={handleRefreshAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading || evalLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Live Resolution Time Summary */}
      {overview?.metrics && (
        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-500">Avg Resolution Time (Live)</p>
            <p className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums">
              {overview.metrics.avgResolutionTimeMinutes !== null &&
              overview.metrics.avgResolutionTimeMinutes !== undefined
                ? `${overview.metrics.avgResolutionTimeMinutes} min`
                : '—'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-500">Median Resolution Time (Live)</p>
            <p className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums">
              {overview.metrics.medianResolutionTimeMinutes !== null &&
              overview.metrics.medianResolutionTimeMinutes !== undefined
                ? `${overview.metrics.medianResolutionTimeMinutes} min`
                : '—'}
            </p>
            <p className="mt-0.5 text-[10px] text-slate-400">Pilot target: &lt; 120 min</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-500">Rescued Shipments (Live)</p>
            <p className="mt-1.5 text-xl font-bold text-emerald-700 tabular-nums">
              {overview.metrics.rescuedShipments}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-500">Rescue Rate (Live)</p>
            <p className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums">
              {overview.metrics.rescuePercentage}%
            </p>
          </div>
        </section>
      )}

      {isDemoMode && voiceStats && (
        <section className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-indigo-950">Demo Sandbox Voice Call Metrics (Mock Provider)</h2>
              <p className="text-xs text-indigo-800/80">
                Updates live as you simulate outbound calls in the Voice Calls tab. Zero real telephony calls are made.
              </p>
            </div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-5">
            {[
              { label: 'Total Calls', value: voiceStats.totalCalls ?? 0 },
              { label: 'Answered', value: voiceStats.answeredCalls ?? 0 },
              { label: 'Completed', value: voiceStats.completedCalls ?? 0 },
              { label: 'Missed / Busy', value: voiceStats.missedCalls ?? 0 },
              { label: 'Success Rate', value: `${voiceStats.callSuccessRate ?? 0}%` },
            ].map((item) => (
              <div key={item.label} className="rounded-lg border border-indigo-100 bg-white p-3">
                <p className="text-[11px] font-medium text-slate-500">{item.label}</p>
                <p className="mt-1 text-xl font-bold text-slate-900 tabular-nums">{item.value}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Daily NDR Trends */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <h3 className="text-sm font-semibold text-slate-900">Daily NDR Trends (Last 14 Days, UTC)</h3>
        {trends.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-400">
            No daily trend events recorded in this period yet.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2">NDR Received</th>
                  <th className="px-3 py-2">Conversations</th>
                  <th className="px-3 py-2">Rescued</th>
                  <th className="px-3 py-2 w-1/3">Volume</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {trends.map((row) => (
                  <tr key={row.date}>
                    <td className="px-3 py-2 font-mono text-slate-700">{row.date}</td>
                    <td className="px-3 py-2 tabular-nums font-semibold text-slate-900">{row.ndrReceived}</td>
                    <td className="px-3 py-2 tabular-nums text-teal-700">{row.conversationsCreated}</td>
                    <td className="px-3 py-2 tabular-nums text-emerald-700">{row.rescued}</td>
                    <td className="px-3 py-2">
                      <div className="flex h-2.5 gap-1">
                        <div
                          className="rounded-full bg-slate-900"
                          style={{ width: `${(row.ndrReceived / maxTrend) * 100}%` }}
                          title={`NDR: ${row.ndrReceived}`}
                        />
                        <div
                          className="rounded-full bg-teal-500"
                          style={{ width: `${(row.rescued / maxTrend) * 100}%` }}
                          title={`Rescued: ${row.rescued}`}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-900">Failure Reason Breakdown</h3>
          {reasons.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-400">No data yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-xs">
              {reasons.map((r) => (
                <li key={r.reasonCode} className="flex justify-between py-2">
                  <span className="text-slate-700">{humanizeLabel(r.reasonCode)}</span>
                  <span className="font-semibold tabular-nums text-slate-900">{r.count}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-900">Language Distribution</h3>
          {languages.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-400">No data yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-xs">
              {languages.map((l) => (
                <li key={l.language} className="flex justify-between py-2">
                  <span className="text-slate-700">{formatLanguageLabel(l.language)}</span>
                  <span className="font-semibold tabular-nums text-slate-900">{l.count}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Stored Read-Only G1 Benchmark — kept strictly separate from live MongoDB metrics */}
      <section className="space-y-4 rounded-xl border border-indigo-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-indigo-700" />
              <h2 className="text-sm font-semibold text-slate-900">G1 300-Conversation Benchmark</h2>
              <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-700">
                Read-Only Snapshot
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Stored benchmark evaluation results — completely separate from live MongoDB operational metrics above. Does not trigger Gemini API calls and is not guaranteed real-world performance.
            </p>
          </div>
          {evalSummary?.generatedAt && (
            <time
              title={`UTC: ${formatUTC(evalSummary.generatedAt)}`}
              className="whitespace-nowrap text-[11px] text-slate-500 tabular-nums"
            >
              Evaluated {formatIST(evalSummary.generatedAt)}
            </time>
          )}
        </div>

        {evalLoading && !evalSummary ? (
          <div className="h-24 animate-pulse rounded-lg bg-slate-100" />
        ) : evalError ? (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{evalError}</span>
          </div>
        ) : evalSummary ? (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {[
                { label: 'Total Conversations', value: evalSummary.completeness.totalDataset },
                {
                  label: 'Evaluated',
                  value: `${evalSummary.completeness.evaluatedCount}/${evalSummary.completeness.totalDataset}`,
                },
                { label: 'Action Accuracy', value: `${evalSummary.overall.accuracyPercent}%` },
                { label: 'Evaluation Errors', value: evalSummary.completeness.errorCount },
                { label: 'Pending', value: evalSummary.completeness.pendingCount },
                { label: 'Safety Violations', value: evalSummary.safetyViolations.totalViolations },
                { label: 'Rescued Shipments', value: evalSummary.usageAndCost.rescuedShipments },
                { label: 'LLM Calls', value: evalSummary.usageAndCost.llmCalls.toLocaleString() },
                { label: 'Total Tokens', value: evalSummary.usageAndCost.totalTokens.toLocaleString() },
                {
                  label: 'Estimated Cost',
                  value: `$${evalSummary.usageAndCost.estimatedCostUsd.toFixed(6)}`,
                  sub:
                    typeof evalSummary.usageAndCost.estimatedCostInr === 'number'
                      ? `~₹${evalSummary.usageAndCost.estimatedCostInr.toFixed(2)} INR`
                      : null,
                },
                {
                  label: 'Est. Cost / Rescued',
                  value: `$${evalSummary.usageAndCost.estimatedCostPerRescuedUsd.toFixed(6)}`,
                  sub:
                    typeof evalSummary.usageAndCost.estimatedCostPerRescuedInr === 'number'
                      ? `~₹${evalSummary.usageAndCost.estimatedCostPerRescuedInr.toFixed(2)} / rescue`
                      : null,
                },
              ].map((item) => (
                <div key={item.label} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                  <p className="text-[11px] font-medium text-slate-500">{item.label}</p>
                  <p className="mt-1 text-lg font-bold tracking-tight text-slate-900 tabular-nums">
                    {item.value}
                  </p>
                  {item.sub && <p className="mt-0.5 text-[10px] text-slate-500 tabular-nums">{item.sub}</p>}
                </div>
              ))}
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Language-Wise Breakdown
              </h3>
              <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {evalSummary.perLanguage.map((row) => (
                  <div
                    key={row.language}
                    className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs"
                  >
                    <div>
                      <p className="font-semibold text-slate-900">{formatLanguageLabel(row.language)}</p>
                      <p className="text-[11px] text-slate-500">
                        {row.errors} errors · {row.safetyViolations} violations
                      </p>
                    </div>
                    <div className="text-right tabular-nums">
                      <p className="inline-flex items-center gap-1 font-bold text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {row.correct}/{row.total}
                      </p>
                      <p className="text-[10px] text-slate-500">{Math.round(row.accuracy * 100)}%</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span>
                <strong>Cost Estimate Notice:</strong> {evalSummary.usageAndCost.costDisclaimer}{' '}
                {evalSummary.usageAndCost.approxUsdToInrRate
                  ? `Approximate INR uses a placeholder conversion rate of ₹${evalSummary.usageAndCost.approxUsdToInrRate}/USD.`
                  : ''}
              </span>
            </div>
          </div>
        ) : null}
      </section>

      {/* Explicit Formulas */}
      {overview?.formulas && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-900">Metric Definitions &amp; Calculation Formulas</h3>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {Object.entries(overview.formulas).map(([k, formula]) => (
              <div key={k} className="rounded-lg bg-slate-50 p-3 text-xs">
                <p className="font-mono font-semibold text-slate-800">{k}</p>
                <p className="mt-0.5 text-slate-500">{formula}</p>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
