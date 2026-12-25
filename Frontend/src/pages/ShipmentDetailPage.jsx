import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, MessageSquareText, RefreshCw } from 'lucide-react';
import { getShipmentDetail, getShipmentTimeline, getTmsActions, reconcileTmsAction } from '../services/platformApi.js';
import { extractApiError } from '../services/apiClient.js';
import { useAuth } from '../context/AuthContext.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import TimelineView from '../components/TimelineView.jsx';
import { formatIST, formatLanguageLabel, humanizeLabel } from '../utils/formatTime.js';

export default function ShipmentDetailPage() {
  const { awb } = useParams();
  const { session } = useAuth();
  const [detail, setDetail] = useState(null);
  const [events, setEvents] = useState([]);
  const [actions, setActions] = useState([]);
  const [reconcilingId, setReconcilingId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(
    async ({ refresh = false } = {}) => {
      try {
        if (refresh) setRefreshing(true);
        const [d, tl, acts] = await Promise.all([
          getShipmentDetail(awb, { refresh }),
          getShipmentTimeline(awb, { order: 'asc', refresh: false }),
          getTmsActions({ awb }),
        ]);
        setDetail(d.data);
        setEvents(tl.events || []);
        setActions(acts.data || []);
        setError('');
      } catch (err) {
        setError(extractApiError(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [awb]
  );

  const handleReconcile = async (actionId, markAs) => {
    setReconcilingId(actionId);
    setNotice('');
    setError('');
    try {
      await reconcileTmsAction(actionId, { markAs });
      setNotice(`Reconciled action ${actionId} as ${markAs} via live TMS snapshot.`);
      await load({ refresh: false });
    } catch (err) {
      setError(extractApiError(err));
    } finally {
      setReconcilingId(null);
    }
  };

  useEffect(() => {
    load();
  }, [load]);

  const summary = detail?.summary;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/shipments"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Shipments
        </Link>
        <div className="flex items-center gap-2">
          {summary?.latestConversation && (
            <Link
              to={`/conversations/${summary.latestConversation.id}`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              <MessageSquareText className="h-3.5 w-3.5" />
              Open Conversation
            </Link>
          )}
          <button
            type="button"
            disabled={refreshing}
            onClick={() => load({ refresh: true })}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Sync From TMS
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs font-medium text-teal-800">
          {notice}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
          {error}
        </div>
      )}

      {loading && !detail ? (
        <div className="h-40 animate-pulse rounded-xl border border-slate-200 bg-white" />
      ) : summary ? (
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs uppercase tracking-wider text-slate-400">Air Waybill</p>
              <h2 className="mt-1 font-mono text-2xl font-bold text-slate-900">{summary.awb}</h2>
              <p className="mt-1 text-xs text-slate-500">
                Last synced {formatIST(summary.lastSyncedAt)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <StatusBadge value={summary.status || summary.ndrStatus} />
              {summary.optedOut && <StatusBadge value="opted_out" />}
              <StatusBadge value={summary.paymentMode} />
            </div>
          </div>

          <dl className="mt-6 grid gap-4 border-t border-slate-100 pt-5 sm:grid-cols-2 lg:grid-cols-4 text-sm">
            <div>
              <dt className="text-xs text-slate-500">Customer (masked)</dt>
              <dd className="mt-1 font-medium text-slate-900">{summary.customerNameMasked || '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Failure Reason</dt>
              <dd className="mt-1 font-medium text-slate-900">{humanizeLabel(summary.failureReason)}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">City / Pincode</dt>
              <dd className="mt-1 font-medium text-slate-900">
                {[summary.city, summary.pincode].filter(Boolean).join(' · ') || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Language</dt>
              <dd className="mt-1 font-medium text-slate-900">
                {summary.language ? formatLanguageLabel(summary.language) : '—'}
              </dd>
            </div>
          </dl>
        </section>
      ) : null}

      {actions.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-base font-semibold text-slate-900">TMS Write-Back Actions</h3>
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3 py-2">Action</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Attempts</th>
                  <th className="px-3 py-2">Idempotency Key</th>
                  <th className="px-3 py-2 text-right">Reconcile</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {actions.map((act) => (
                  <tr key={act._id}>
                    <td className="px-3 py-2 font-medium text-slate-800">{humanizeLabel(act.actionType)}</td>
                    <td className="px-3 py-2"><StatusBadge value={act.status} /></td>
                    <td className="px-3 py-2 tabular-nums text-slate-600">{act.attemptCount}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-500">{act.idempotencyKey}</td>
                    <td className="px-3 py-2 text-right">
                      {act.status === 'ambiguous' && !session.isEvaluator && !session.readOnly ? (
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            disabled={reconcilingId === act._id}
                            onClick={() => handleReconcile(act._id, 'reconciled')}
                            className="rounded border border-teal-300 bg-teal-50 px-2 py-1 text-[11px] font-medium text-teal-800 hover:bg-teal-100 disabled:opacity-40"
                          >
                            Mark Reconciled
                          </button>
                          <button
                            type="button"
                            disabled={reconcilingId === act._id}
                            onClick={() => handleReconcile(act._id, 'failed')}
                            className="rounded border border-rose-300 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-40"
                          >
                            Mark Failed
                          </button>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="space-y-4">
        <h3 className="text-base font-semibold text-slate-900">Append-Only Shipment Timeline</h3>
        <TimelineView events={events} />
      </section>
    </div>
  );
}
