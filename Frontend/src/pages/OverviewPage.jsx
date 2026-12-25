import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Info,
  MessageSquare,
  Package,
  RefreshCw,
  Repeat,
  ShieldAlert,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  getFailureReasonMetrics,
  getLanguageMetrics,
  getOverviewMetrics,
  getSystemHealth,
  getTmsSyncStatus,
  triggerTmsSync,
} from '../services/platformApi.js';
import { extractApiError } from '../services/apiClient.js';
import { useAuth } from '../context/AuthContext.jsx';
import usePolling from '../hooks/usePolling.js';
import { formatIST, formatLanguageLabel, humanizeLabel } from '../utils/formatTime.js';

export default function OverviewPage() {
  const { promptSignIn } = useAuth();
  const [metrics, setMetrics] = useState(null);
  const [formulas, setFormulas] = useState({});
  const [reasons, setReasons] = useState([]);
  const [languages, setLanguages] = useState([]);
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState(null);
  const [syncNotice, setSyncNotice] = useState('');
  const [error, setError] = useState('');
  const [lastRefreshed, setLastRefreshed] = useState(null);
  const [showFormulas, setShowFormulas] = useState(false);
  const syncStartingRef = useRef(false);
  const pollErrorsRef = useRef(0);
  const loadSeqRef = useRef(0);

  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const [ov, fr, lg, sys, syncSt] = await Promise.all([
        getOverviewMetrics(),
        getFailureReasonMetrics(),
        getLanguageMetrics(),
        getSystemHealth(),
        getTmsSyncStatus('open'),
      ]);
      if (seq !== loadSeqRef.current) return;
      setMetrics(ov.metrics);
      setFormulas(ov.formulas || {});
      setReasons(fr.data || []);
      setLanguages(lg.data || []);
      setHealth(sys);
      const prog = syncSt?.progress || null;
      setSyncProgress(prog);
      setSyncing(Boolean(prog?.running));
      setError('');
      setLastRefreshed(new Date());
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      if (err?.response?.status === 401) {
        promptSignIn('Enter your OPERATOR_API_KEY or EVALUATOR_API_KEY to load live metrics.', err);
      }
      setError(extractApiError(err));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [promptSignIn]);

  useEffect(() => {
    loadAll();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [loadAll]);

  // Fast 2s progress polling while background sync is running (tolerates transient Render cold starts)
  usePolling(
    useCallback(async () => {
      try {
        const res = await getTmsSyncStatus('open');
        pollErrorsRef.current = 0;
        const prog = res?.progress || null;
        setSyncProgress(prog);
        if (!prog?.running) {
          setSyncing(false);
          if (prog?.status === 'completed') {
            setSyncNotice(
              `TMS sync completed: fetched ${prog.fetched}, inserted ${prog.inserted}, updated ${prog.updated}, skipped ${prog.skipped}, failed ${prog.failed}, remaining ${prog.remaining ?? 0}.`
            );
          } else if (prog?.status === 'failed') {
            setSyncNotice('');
            setError(
              prog?.lastError?.message ||
                `TMS sync failed at page ${prog?.currentPage || 1}. Click Resume Sync to continue.`
            );
          }
          await loadAll();
        }
      } catch {
        pollErrorsRef.current += 1;
        if (pollErrorsRef.current >= 2) {
          setSyncNotice(
            'Sync is still running in the background — server may be waking up or rate-limiting. Retrying status check...'
          );
        }
      }
    }, [loadAll]),
    2000,
    syncing
  );

  usePolling(loadAll, 20000, !syncing);

  const handleSync = async () => {
    if (syncing || syncStartingRef.current) return;
    syncStartingRef.current = true;
    pollErrorsRef.current = 0;
    setSyncNotice('');
    setError('');
    try {
      const res = await triggerTmsSync({ status: 'open', resume: true, background: true });
      setSyncProgress(res.progress || null);
      setSyncing(true);
      setSyncNotice(
        res.alreadyRunning
          ? 'A background TMS sync is already running. You can safely navigate to other tabs while progress continues.'
          : 'Background TMS sync started. You can safely navigate to other tabs — progress continues automatically.'
      );
    } catch (err) {
      setError(extractApiError(err));
    } finally {
      syncStartingRef.current = false;
    }
  };

  const syncStatus = syncing ? 'running' : syncProgress?.status || 'idle';
  const canResume = syncStatus === 'failed' && (syncProgress?.lastSuccessfulPage || 0) >= 1;

  const kpis = metrics
    ? [
        { label: 'Total NDR Shipments', value: metrics.totalNdrShipments, icon: Package, tone: 'slate', key: 'totalNdrShipments' },
        { label: 'Customers Contacted', value: metrics.customersContacted, icon: Users, tone: 'teal', key: 'customersContacted' },
        { label: 'Conversations Resolved', value: metrics.conversationsResolved, icon: CheckCircle2, tone: 'emerald', key: 'conversationsResolved' },
        { label: 'Re-attempts Scheduled', value: metrics.reattemptsScheduled, icon: Repeat, tone: 'teal', key: 'reattemptsScheduled' },
        { label: 'Rescued Shipments', value: metrics.rescuedShipments, icon: TrendingUp, tone: 'emerald', key: 'rescuedShipments' },
        { label: 'Rescue Percentage', value: `${metrics.rescuePercentage}%`, icon: TrendingUp, tone: 'navy', key: 'rescuePercentage' },
        {
          label: 'Avg Time to Resolve',
          value: metrics.avgResolutionTimeMinutes !== null ? `${metrics.avgResolutionTimeMinutes} min` : '—',
          icon: Clock,
          tone: 'slate',
          key: 'avgResolutionTimeMinutes',
        },
        { label: 'Pending Conversations', value: metrics.pendingConversations, icon: MessageSquare, tone: 'amber', key: 'pendingConversations' },
        { label: 'Escalated Conversations', value: metrics.escalatedConversations, icon: ShieldAlert, tone: 'orange', key: 'escalatedConversations' },
        { label: 'Opt-outs (STOP)', value: metrics.optOuts, icon: Ban, tone: 'rose', key: 'optOuts' },
      ]
    : [];

  const maxReason = Math.max(1, ...reasons.map((r) => r.count));
  const maxLang = Math.max(1, ...languages.map((l) => l.count));
  const dbState = health?.health?.database?.state || 'checking';
  const dbIndicator =
    dbState === 'connected'
      ? { text: 'text-emerald-700', dot: 'bg-emerald-500' }
      : dbState === 'connecting' || dbState === 'checking'
        ? { text: 'text-amber-700', dot: 'bg-amber-500' }
        : { text: 'text-rose-700', dot: 'bg-rose-500' };

  return (
    <div className="space-y-6">
      {/* Top Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
          <span className={`inline-flex items-center gap-1.5 font-medium ${dbIndicator.text}`}>
            <span className={`h-2 w-2 rounded-full ${dbIndicator.dot}`} />
            DB: {dbState}
          </span>
          <span>
            TMS: {health?.tms?.tms?.configured ? 'Connected' : 'Not configured'}
          </span>
          <span>
            LLM: {health?.health?.integrations?.llmConfigured ? 'Configured' : 'Missing'}
          </span>
          {lastRefreshed && (
            <span className="text-slate-400">Updated {formatIST(lastRefreshed)}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowFormulas((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Info className="h-3.5 w-3.5" />
            {showFormulas ? 'Hide Formulas' : 'Metric Formulas'}
          </button>
          <button
            type="button"
            onClick={loadAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleSync}
            disabled={syncing}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white transition disabled:cursor-not-allowed disabled:opacity-60 ${
              syncStatus === 'failed'
                ? 'bg-rose-600 hover:bg-rose-700'
                : syncStatus === 'completed'
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-teal-600 hover:bg-teal-700'
            }`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing
              ? 'RUNNING · Syncing NDRs...'
              : syncStatus === 'failed'
                ? canResume
                  ? 'FAILED · Resume Sync'
                  : 'FAILED · Retry Sync'
                : syncStatus === 'completed'
                  ? 'COMPLETED · Re-sync Open NDRs'
                  : 'Sync Open NDRs'}
          </button>
        </div>
      </div>

      {syncNotice && (
        <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2.5 text-xs font-medium text-teal-800">
          {syncNotice}
        </div>
      )}

      {syncProgress && (syncProgress.running || syncProgress.status === 'failed' || syncProgress.status === 'completed') && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-900">
              TMS NDR Sync:{' '}
              <span className={syncProgress.status === 'failed' ? 'text-rose-600' : syncProgress.running ? 'text-teal-700' : 'text-emerald-700'}>
                {syncProgress.status.toUpperCase()}
              </span>
              {syncProgress.totalPages
                ? ` · Page ${syncProgress.currentPage} / ${syncProgress.totalPages}`
                : syncProgress.pagesFetched
                  ? ` · ${syncProgress.pagesFetched} pages`
                  : ''}
            </span>
            <span className="font-semibold tabular-nums text-slate-700">
              {syncProgress.percentComplete ?? 0}%
            </span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-2 rounded-full transition-all duration-300 ${
                syncProgress.status === 'failed'
                  ? 'bg-rose-500'
                  : syncProgress.running
                    ? 'bg-teal-500'
                    : 'bg-emerald-500'
              }`}
              style={{ width: `${Math.max(syncProgress.running ? 4 : 0, syncProgress.percentComplete ?? 0)}%` }}
            />
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2 text-[11px] sm:grid-cols-6">
            <div><span className="text-slate-400">Fetched</span><p className="font-semibold tabular-nums text-slate-900">{syncProgress.fetched ?? 0}</p></div>
            <div><span className="text-slate-400">Inserted</span><p className="font-semibold tabular-nums text-emerald-700">{syncProgress.inserted ?? 0}</p></div>
            <div><span className="text-slate-400">Updated</span><p className="font-semibold tabular-nums text-teal-700">{syncProgress.updated ?? 0}</p></div>
            <div><span className="text-slate-400">Skipped</span><p className="font-semibold tabular-nums text-slate-700">{syncProgress.skipped ?? 0}</p></div>
            <div><span className="text-slate-400">Failed</span><p className="font-semibold tabular-nums text-rose-600">{syncProgress.failed ?? 0}</p></div>
            <div><span className="text-slate-400">Remaining</span><p className="font-semibold tabular-nums text-slate-900">{syncProgress.remaining ?? '—'}</p></div>
          </div>
          {syncProgress.running && (
            <p className="mt-2 rounded-lg border border-teal-200 bg-teal-50/70 px-3 py-1.5 text-[11px] font-medium text-teal-800">
              Sync continues in the background — you can navigate to other tabs and return anytime. TMS API requests stay strictly within 30 req/min.
            </p>
          )}
          {syncProgress.lastError?.message && (
            <p className="mt-2 text-xs text-rose-600">
              Last error: {syncProgress.lastError.message} — Click &quot;{canResume ? 'FAILED · Resume Sync' : 'FAILED · Retry Sync'}&quot; to continue from page {(syncProgress.lastSuccessfulPage || 0) + 1}.
            </p>
          )}
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* KPI Grid */}
      {loading && !metrics ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {Array.from({ length: 10 }).map((_, idx) => (
            <div key={idx} className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white p-4" />
          ))}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {kpis.map(({ label, value, icon: Icon, tone, key }) => {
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
              <div
                key={key}
                title={formulas[key] || ''}
                className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs transition hover:border-teal-300"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-500">{label}</span>
                  <span className={`flex h-7 w-7 items-center justify-center rounded-lg ${accent}`}>
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                </div>
                <p className="mt-3 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
                  {value}
                </p>
                {showFormulas && formulas[key] && (
                  <p className="mt-2 text-[10px] leading-snug text-slate-400">{formulas[key]}</p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Distributions */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Failure Reason Distribution</h2>
            <Link to="/shipments" className="text-xs font-medium text-teal-700 hover:underline">
              View queue
            </Link>
          </div>
          {reasons.length === 0 ? (
            <p className="mt-6 text-center text-sm text-slate-400">
              No production shipments synced yet. Click &quot;Sync Open NDRs&quot; to pull live data from TMS.
            </p>
          ) : (
            <div className="mt-4 space-y-3">
              {reasons.map((r) => (
                <div key={r.reasonCode}>
                  <div className="flex justify-between text-xs">
                    <span className="font-medium text-slate-700">{humanizeLabel(r.reasonCode)}</span>
                    <span className="font-semibold text-slate-900 tabular-nums">{r.count}</span>
                  </div>
                  <div className="mt-1 h-2 rounded-full bg-slate-100">
                    <div
                      className="h-2 rounded-full bg-slate-900 transition-all"
                      style={{ width: `${Math.max(4, (r.count / maxReason) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Conversation Language Mix</h2>
              <p className="text-[11px] text-slate-400">
                All conversation records{metrics ? ` (${metrics.totalConversations} total · ${metrics.customersContacted} contacted)` : ''}
              </p>
            </div>
            <Link to="/conversations" className="text-xs font-medium text-teal-700 hover:underline">
              Open inbox
            </Link>
          </div>
          {languages.length === 0 ? (
            <p className="mt-6 text-center text-sm text-slate-400">
              No production conversations recorded yet.
            </p>
          ) : (
            <div className="mt-4 space-y-3">
              {languages.map((l) => (
                <div key={l.language}>
                  <div className="flex justify-between text-xs">
                    <span className="font-medium text-slate-700">{formatLanguageLabel(l.language)}</span>
                    <span className="font-semibold text-slate-900 tabular-nums">{l.count}</span>
                  </div>
                  <div className="mt-1 h-2 rounded-full bg-slate-100">
                    <div
                      className="h-2 rounded-full bg-teal-500 transition-all"
                      style={{ width: `${Math.max(4, (l.count / maxLang) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
