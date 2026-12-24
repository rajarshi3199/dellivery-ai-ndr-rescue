import { Activity, AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import useHealthStatus from '../hooks/useHealthStatus.js';

function HomePage() {
  const { health, loading, error, refresh } = useHealthStatus();

  return (
    <div className="space-y-8">
      <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-8">
        <h1 className="text-2xl font-bold tracking-tight text-white">
          Operations Console
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-slate-400">
          Platform foundation is initialized and ready for TMS sandbox integration,
          multilingual NDR outreach workflows, policy guardrails, and live operations
          metrics. No mock metrics or simulated AI responses are displayed.
        </p>
      </section>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Activity className="h-5 w-5 text-emerald-400" />
            <h2 className="text-lg font-semibold text-white">Backend Health Check</h2>
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        <div className="mt-5">
          {loading && !health && !error && (
            <p className="text-sm text-slate-400">Checking GET /api/health...</p>
          )}

          {error && (
            <div className="flex items-start gap-2.5 rounded-lg border border-rose-900/60 bg-rose-950/40 p-4 text-sm text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div>
                <p className="font-medium">Unable to reach backend API</p>
                <p className="mt-1 text-xs text-rose-300/80">{error}</p>
              </div>
            </div>
          )}

          {health && !error && (
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                <p className="text-xs uppercase tracking-wider text-slate-500">API Status</p>
                <p className="mt-1.5 flex items-center gap-1.5 text-sm font-medium text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  {health.status}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                <p className="text-xs uppercase tracking-wider text-slate-500">Database</p>
                <p className="mt-1.5 text-sm font-medium text-slate-200">
                  {health.database?.state || 'unknown'}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                <p className="text-xs uppercase tracking-wider text-slate-500">Eval Endpoints</p>
                <p className="mt-1.5 text-sm font-medium text-slate-200">
                  {health.evaluationEndpointsEnabled ? 'enabled' : 'disabled'}
                </p>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

export default HomePage;
