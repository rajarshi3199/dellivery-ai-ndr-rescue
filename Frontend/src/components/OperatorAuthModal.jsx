import { useState, useEffect } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';

export default function OperatorAuthModal() {
  const { session, verifying, saveSession, clearApiKey, authModalOpen, setAuthModalOpen, authError } = useAuth();
  const [operatorId, setOperatorId] = useState(session.operatorId);
  const [role, setRole] = useState(session.role);
  const [apiKey, setApiKey] = useState(session.apiKey);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (authModalOpen) {
      setOperatorId(session.operatorId);
      setRole(session.role);
      setApiKey(session.apiKey);
      setSubmitting(false);
    }
  }, [authModalOpen, session]);

  if (!authModalOpen) return null;

  const isBusy = submitting || verifying;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isBusy) return;
    setSubmitting(true);
    try {
      await saveSession({ operatorId, role, apiKey });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-teal-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">Live Production Session</h2>
              <p className="text-xs text-slate-500">Optional — only needed to access real production data. Clear to use Demo Mode.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setAuthModalOpen(false)}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {authError && (
          <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {authError}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700">Operator ID</label>
            <input
              type="text"
              value={operatorId}
              onChange={(e) => setOperatorId(e.target.value)}
              required
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 focus:outline-none"
              placeholder="e.g. ops-ananya"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">Role</label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 focus:outline-none"
            >
              <option value="operator">Operator (Takeover & Reply)</option>
              <option value="admin">Admin</option>
              <option value="viewer">Viewer (Read-only)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Access Key <span className="font-normal text-slate-400">(OPERATOR_API_KEY or EVALUATOR_API_KEY)</span>
            </label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              autoComplete="off"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 focus:outline-none"
              placeholder="Paste access key (evaluator keys are read-only)"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              Evaluator keys are locked to read-only viewer permissions by the server regardless of the role selected above.
            </p>
          </div>

          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                clearApiKey();
                setAuthModalOpen(false);
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-700 disabled:opacity-50"
            >
              Use Demo Mode (No Key)
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isBusy ? 'Verifying...' : 'Save Session'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
