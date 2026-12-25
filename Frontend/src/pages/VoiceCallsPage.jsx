import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Info,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  RefreshCw,
  TrendingUp,
  User,
} from 'lucide-react';
import {
  getCalledConversationIds,
  getConversations,
  getVoiceCallDetail,
  getVoiceCalls,
  getVoiceCallStats,
  initiateMockVoiceCall,
} from '../services/platformApi.js';
import { extractApiError } from '../services/apiClient.js';
import { useAuth } from '../context/AuthContext.jsx';
import usePolling from '../hooks/usePolling.js';
import StatusBadge from '../components/StatusBadge.jsx';
import { formatIST, formatLanguageLabel, humanizeLabel } from '../utils/formatTime.js';

const SCENARIO_OPTIONS = [
  { value: 'confirm_delivery', label: 'Customer confirms delivery' },
  { value: 'reschedule_slot', label: 'Customer requests another slot' },
  { value: 'address_correction', label: 'Customer requests address correction' },
  { value: 'never_ordered', label: 'Customer says they never ordered (RTO)' },
  { value: 'no_answer', label: 'Customer does not answer' },
  { value: 'busy', label: 'Customer line busy' },
  { value: 'failed', label: 'Simulated call failure' },
];

export default function VoiceCallsPage() {
  const { promptSignIn } = useAuth();
  const [stats, setStats] = useState(null);
  const [calls, setCalls] = useState([]);
  const [conversations, setConversations] = useState([]);
  const [ineligibleSummary, setIneligibleSummary] = useState({ total: 0, optedOut: 0, takeover: 0, closed: 0, alreadyCalled: 0 });
  const [selectedCall, setSelectedCall] = useState(null);
  const [selectedConvId, setSelectedConvId] = useState('');
  const [scenario, setScenario] = useState('confirm_delivery');
  const [testMode, setTestMode] = useState(false);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [simulating, setSimulating] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const requestSeqRef = useRef(0);

  const loadAll = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      const [st, list, calledRes, convRes] = await Promise.all([
        getVoiceCallStats(),
        getVoiceCalls({ status: statusFilter || undefined }),
        getCalledConversationIds(),
        getConversations({ includeEval: 'true', limit: 100 }),
      ]);
      if (seq !== requestSeqRef.current) return;
      setStats(st.stats);
      const rows = list.data || [];
      setCalls(rows);
      // Always derive already-called conversations independently of history statusFilter & limit.
      const calledConvIds = new Set((calledRes.conversationIds || []).map(String));
      const allConvs = convRes.data || [];
      const summary = { total: allConvs.length, optedOut: 0, takeover: 0, closed: 0, alreadyCalled: 0 };
      const allowTestRetry = Boolean(testMode && st.stats?.testModeAllowed);
      const eligibleConvs = allConvs.filter((c) => {
        if (c.status === 'opted_out') { summary.optedOut += 1; return false; }
        if (c.status === 'human_takeover' || c.humanTakeover?.active) { summary.takeover += 1; return false; }
        if (c.status === 'resolved' || c.status === 'closed_politely') { summary.closed += 1; return false; }
        if (calledConvIds.has(String(c._id))) {
          summary.alreadyCalled += 1;
          if (!allowTestRetry) return false;
        }
        return ['active', 'awaiting_confirmation', 'escalated_to_ops'].includes(c.status);
      });
      setIneligibleSummary(summary);
      setConversations(eligibleConvs);
      // Keep selection only if still eligible; otherwise clear or fall back to first eligible row.
      setSelectedConvId((prev) =>
        prev && eligibleConvs.some((c) => String(c._id) === String(prev))
          ? prev
          : eligibleConvs[0]?._id || ''
      );
      setSelectedCall((prev) => prev || rows[0] || null);
      setError('');
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (err?.response?.status === 401) {
        promptSignIn('Sign in to access voice call logs.', err);
      }
      setError(extractApiError(err));
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [statusFilter, testMode, promptSignIn]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  usePolling(loadAll, 15000, true);

  const handleSelectRow = async (call) => {
    setSelectedCall(call);
    try {
      const res = await getVoiceCallDetail(call._id);
      if (res.data) setSelectedCall(res.data);
    } catch {
      // keep existing row snapshot
    }
  };

  const handleSimulateCall = async (e) => {
    e.preventDefault();
    if (!selectedConvId) return;
    setSimulating(true);
    setNotice('');
    setError('');
    try {
      const res = await initiateMockVoiceCall({
        conversationId: selectedConvId,
        scenario,
        testMode: Boolean(testMode && stats?.testModeAllowed),
      });
      setSelectedCall(res.data);
      setNotice(
        `${res.data.isTestCall ? '[TEST] ' : ''}Mock voice call simulated for ${res.data.awb} (${humanizeLabel(res.data.outcome)}). No real call placed or TMS write performed.`
      );
      await loadAll();
    } catch (err) {
      setError(extractApiError(err));
    } finally {
      setSimulating(false);
    }
  };

  const kpis = stats
    ? [
        { label: 'Total Calls', value: stats.totalCalls, icon: PhoneCall, tone: 'slate' },
        { label: 'Answered Calls', value: stats.answeredCalls, icon: PhoneIncoming, tone: 'teal' },
        { label: 'Missed Calls', value: stats.missedCalls, icon: PhoneMissed, tone: 'amber' },
        { label: 'Busy Calls', value: stats.busyCalls ?? 0, icon: PhoneOff, tone: 'orange' },
        { label: 'Failed Calls', value: stats.failedCalls, icon: PhoneOff, tone: 'rose' },
        { label: 'Completed Calls', value: stats.completedCalls, icon: CheckCircle2, tone: 'emerald' },
        { label: 'Call Success Rate', value: `${stats.callSuccessRate}%`, icon: TrendingUp, tone: 'navy' },
      ]
    : [];
  const testStats = stats?.testStats || null;

  return (
    <div className="space-y-6">
      {/* Clear Mock Label Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-200 bg-teal-50/70 px-4 py-3 text-xs text-teal-900">
        <div className="flex items-center gap-2">
          <Info className="h-4 w-4 shrink-0 text-teal-700" />
          <span>
            <strong>Mock Voice Integration:</strong> Simulated outbound calls only. No real phone calls are placed, and no Exotel/Twilio credentials or real phone numbers are used.
          </span>
        </div>
        <button
          type="button"
          onClick={loadAll}
          className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-white px-3 py-1.5 font-medium text-teal-800 hover:bg-teal-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {/* KPI Cards — Production-Flow Mock Calls (excludes Dev Test Calls) */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Normal Mock-Call Metrics
          </h2>
          <span className="text-[11px] text-slate-500">Excludes dev test-mode calls</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
          {loading && !stats
            ? Array.from({ length: 7 }).map((_, i) => (
                <div key={i} className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white" />
              ))
            : kpis.map(({ label, value, icon: Icon, tone }) => {
                const accent =
                  tone === 'emerald'
                    ? 'bg-emerald-50 text-emerald-700'
                    : tone === 'teal'
                      ? 'bg-teal-50 text-teal-700'
                      : tone === 'amber'
                        ? 'bg-amber-50 text-amber-700'
                        : tone === 'orange'
                          ? 'bg-orange-50 text-orange-700'
                          : tone === 'rose'
                            ? 'bg-rose-50 text-rose-700'
                            : tone === 'navy'
                              ? 'bg-slate-900 text-teal-300'
                              : 'bg-slate-100 text-slate-700';
                return (
                  <div key={label} className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-500">{label}</span>
                      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${accent}`}>
                        <Icon className="h-3.5 w-3.5" />
                      </span>
                    </div>
                    <p className="mt-2.5 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
                      {value}
                    </p>
                  </div>
                );
              })}
        </div>

        {/* Dedicated Dev Test-Call Metrics */}
        {testStats && (testStats.totalCalls > 0 || stats?.testModeAllowed) && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/50 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-900">
                  Dev Test Calls
                </span>
                <span className="text-xs text-amber-900">Tracked separately from normal mock-call metrics</span>
              </div>
              <div className="flex flex-wrap gap-4 text-xs text-amber-950 tabular-nums">
                <span>Total: <strong>{testStats.totalCalls}</strong></span>
                <span>Answered: <strong>{testStats.answeredCalls}</strong></span>
                <span>Missed: <strong>{testStats.missedCalls}</strong></span>
                <span>Busy: <strong>{testStats.busyCalls ?? 0}</strong></span>
                <span>Failed: <strong>{testStats.failedCalls}</strong></span>
                <span>Completed: <strong>{testStats.completedCalls}</strong></span>
                <span>Success: <strong>{testStats.callSuccessRate}%</strong></span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Simulate Mock Call Form */}
      <form
        onSubmit={handleSimulateCall}
        className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
      >
        <div className="min-w-[220px] flex-1">
          <label className="block text-xs font-medium text-slate-700">Eligible Conversation (AWB)</label>
          <select
            value={selectedConvId}
            onChange={(e) => setSelectedConvId(e.target.value)}
            required
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:border-teal-500 focus:outline-none"
          >
            {conversations.length === 0 ? (
              <option value="">No eligible conversations yet</option>
            ) : (
              conversations.map((c) => (
                <option key={c._id} value={c._id}>
                  {c.awb} · {formatLanguageLabel(c.language)} · {humanizeLabel(c.status)}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="min-w-[220px] flex-1">
          <label className="block text-xs font-medium text-slate-700">Simulated Scenario</label>
          <select
            value={scenario}
            onChange={(e) => setScenario(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-teal-500 focus:outline-none"
          >
            {SCENARIO_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>

          <button
            type="submit"
            disabled={simulating || !selectedConvId}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
          >
            <PhoneCall className="h-3.5 w-3.5" />
            {simulating ? 'Simulating...' : testMode ? 'Run Test Scenario' : 'Simulate Mock Call'}
          </button>

          {stats?.testModeAllowed && (
            <label className="flex w-full items-center gap-2 border-t border-slate-100 pt-2.5 text-xs text-amber-800">
              <input
                type="checkbox"
                checked={testMode}
                onChange={(e) => {
                  const next = e.target.checked;
                  setTestMode(next);
                  if (!next) setSelectedConvId('');
                }}
                className="rounded border-amber-400 text-amber-600 focus:ring-amber-500"
              />
              <span>
                <strong>Dev Test Mode:</strong> Allow multiple scenarios on the same eligible conversation (labeled <code className="rounded bg-amber-100 px-1 text-[10px]">TEST</code>; never bypasses STOP/opt-out, takeover, or closed checks; no TMS write-backs).
              </span>
            </label>
          )}
        </form>

        {conversations.length === 0 && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
            {ineligibleSummary.total === 0 ? (
              <>
                No conversations exist yet. Open <Link to="/shipments" className="font-semibold underline">Shipments / NDR</Link> and click <strong>Contact</strong> on any open shipment to start one.
              </>
            ) : (
              <>
                <strong>{ineligibleSummary.total}</strong> existing conversation(s) are safely excluded from voice calling (
                {ineligibleSummary.optedOut} opted out, {ineligibleSummary.takeover} human takeover,{' '}
                {ineligibleSummary.closed} resolved/closed, {ineligibleSummary.alreadyCalled} already called).
                {' '}Resume AI on a taken-over thread in <Link to="/conversations" className="font-semibold underline">Conversations</Link> or click <strong>Contact</strong> on a new open shipment in <Link to="/shipments" className="font-semibold underline">Shipments / NDR</Link>.
              </>
            )}
          </p>
        )}

      {notice && (
        <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2.5 text-xs font-medium text-teal-800">
          {notice}
        </div>
      )}
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* History Table + Details Panel */}
      <div className="grid gap-6 lg:grid-cols-12">
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Mock Call History</h2>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs focus:border-teal-500 focus:outline-none"
            >
              <option value="">All statuses</option>
              <option value="completed">Completed</option>
              <option value="no_answer">No Answer</option>
              <option value="busy">Busy</option>
              <option value="failed">Failed</option>
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">AWB</th>
                  <th className="px-4 py-2.5">Language</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Attempt</th>
                  <th className="px-4 py-2.5">Call Time</th>
                  <th className="px-4 py-2.5">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {calls.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-400">
                      No mock voice calls recorded yet. Simulate one above or wait for an unanswered reminder cycle.
                    </td>
                  </tr>
                ) : (
                  calls.map((c) => {
                    const active = selectedCall?._id === c._id;
                    return (
                      <tr
                        key={c._id}
                        onClick={() => handleSelectRow(c)}
                        className={`cursor-pointer transition ${active ? 'bg-teal-50/70' : 'hover:bg-slate-50'}`}
                      >
                        <td className="px-4 py-3 font-mono font-semibold text-teal-700">
                          <span className="inline-flex items-center gap-1.5">
                            {c.awb}
                            {c.isTestCall && (
                              <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 font-sans text-[9px] font-bold uppercase tracking-wide text-amber-800">
                                Test
                              </span>
                            )}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-slate-700">{formatLanguageLabel(c.language)}</td>
                        <td className="px-4 py-3">
                          <StatusBadge value={c.status} />
                        </td>
                        <td className="px-4 py-3 tabular-nums text-slate-700">#{c.attemptNumber}</td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-500">
                          {formatIST(c.initiatedAt || c.createdAt)}
                        </td>
                        <td className="px-4 py-3 text-slate-700">{humanizeLabel(c.outcome)}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Call Details Panel */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-5">
          {!selectedCall ? (
            <p className="py-10 text-center text-sm text-slate-400">
              Select a mock call from the table to inspect transcript and timeline.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <Link
                    to={`/shipments/${encodeURIComponent(selectedCall.awb)}`}
                    className="inline-flex items-center gap-2 font-mono text-base font-bold text-slate-900 hover:text-teal-700 hover:underline"
                  >
                    {selectedCall.awb}
                    {selectedCall.isTestCall && (
                      <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 font-sans text-[10px] font-bold uppercase tracking-wide text-amber-800">
                        Test Call
                      </span>
                    )}
                  </Link>
                  <p className="text-xs text-slate-500">
                    {formatLanguageLabel(selectedCall.language)} · Attempt #{selectedCall.attemptNumber} · {selectedCall.durationSeconds || 0}s · Mock Provider
                  </p>
                </div>
                <StatusBadge value={selectedCall.status} />
              </div>

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Simulated Call Transcript
                </h3>
                {(!selectedCall.transcript || selectedCall.transcript.length === 0) ? (
                  <p className="mt-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-500">
                    {selectedCall.status === 'busy'
                      ? `No conversation — customer line was busy (${selectedCall.failureReason || 'SIMULATED_LINE_BUSY'}).`
                      : selectedCall.failureReason
                        ? `No conversation — ${selectedCall.failureReason}`
                        : 'No conversation — customer did not answer.'}
                  </p>
                ) : (
                  <div className="mt-2 space-y-2">
                    {selectedCall.transcript.map((line, i) => (
                      <div
                        key={i}
                        className={`rounded-xl p-3 text-xs ${
                          line.speaker === 'agent'
                            ? 'bg-teal-50 text-teal-950 border border-teal-100'
                            : 'bg-slate-100 text-slate-900'
                        }`}
                      >
                        <div className="mb-1 flex items-center gap-1 font-semibold text-[10px] uppercase tracking-wide text-slate-500">
                          {line.speaker === 'agent' ? <Bot className="h-3 w-3 text-teal-700" /> : <User className="h-3 w-3" />}
                          {line.speaker === 'agent' ? 'AI Voice Agent (Mock)' : 'Customer (Simulated)'}
                        </div>
                        <p className="leading-relaxed">{line.text}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Call State Timeline
                </h3>
                <ol className="mt-2 space-y-2 border-l-2 border-slate-200 pl-4 text-xs">
                  {(selectedCall.stateHistory || []).map((st, idx) => (
                    <li key={idx} className="space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <StatusBadge value={st.status} />
                        <span className="tabular-nums text-[10px] text-slate-400">
                          {formatIST(st.at, { withSeconds: true })}
                        </span>
                      </div>
                      {st.note && <p className="text-[11px] text-slate-500">{st.note}</p>}
                    </li>
                  ))}
                </ol>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
