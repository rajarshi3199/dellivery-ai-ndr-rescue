import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, MessageSquareText, RefreshCw } from 'lucide-react';
import {
  executeDemoShipmentAction,
  getShipmentDetail,
  getShipmentTimeline,
  getTmsActions,
  reconcileTmsAction,
} from '../services/platformApi.js';
import { extractApiError } from '../services/apiClient.js';
import { useAuth } from '../context/AuthContext.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import TimelineView from '../components/TimelineView.jsx';
import { formatIST, formatLanguageLabel, humanizeLabel } from '../utils/formatTime.js';

export default function ShipmentDetailPage() {
  const { awb } = useParams();
  const { session, isDemoMode } = useAuth();
  const [detail, setDetail] = useState(null);
  const [events, setEvents] = useState([]);
  const [actions, setActions] = useState([]);
  const [reconcilingId, setReconcilingId] = useState(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoDate, setDemoDate] = useState(() => {
    const dt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    if (dt.getUTCDay() === 0) dt.setUTCDate(dt.getUTCDate() + 1);
    return dt.toISOString().slice(0, 10);
  });
  const [demoSlot, setDemoSlot] = useState('afternoon');
  const [demoPincode, setDemoPincode] = useState('560001');
  const [demoLine1, setDemoLine1] = useState('Synthetic Flat 101, Demo Avenue');
  const [demoCity, setDemoCity] = useState('Bengaluru');
  const [demoRtoReason, setDemoRtoReason] = useState('Customer declined delivery');
  const [demoStatus, setDemoStatus] = useState('REATTEMPT_SCHEDULED');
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

  const handleDemoAction = async (actionType, payload, successMsg) => {
    setDemoBusy(true);
    setNotice('');
    setError('');
    try {
      await executeDemoShipmentAction(awb, actionType, payload);
      setNotice(successMsg);
      await load({ refresh: false });
    } catch (err) {
      setError(extractApiError(err));
    } finally {
      setDemoBusy(false);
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

      {isDemoMode && summary && (
        <section className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-indigo-950">Interactive Mock TMS Workflows (Demo Sandbox)</h3>
              <p className="text-xs text-indigo-800/80">
                Safely test reattempt, address validation (try 999999 to trigger rejection), prepaid switch, RTO, opt-out, and status changes. Zero production writes.
              </p>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {/* Reattempt */}
            <div className="rounded-lg border border-indigo-100 bg-white p-3.5 space-y-2">
              <p className="text-xs font-semibold text-slate-800">Schedule Reattempt</p>
              <div className="flex gap-2">
                <input
                  type="date"
                  value={demoDate}
                  onChange={(e) => setDemoDate(e.target.value)}
                  className="flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
                />
                <select
                  value={demoSlot}
                  onChange={(e) => setDemoSlot(e.target.value)}
                  className="rounded border border-slate-300 px-2 py-1 text-xs"
                >
                  <option value="morning">Morning</option>
                  <option value="afternoon">Afternoon</option>
                  <option value="evening">Evening</option>
                </select>
              </div>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() =>
                  handleDemoAction('reattempt', { date: demoDate, slot: demoSlot }, `Mock reattempt scheduled for ${demoDate} (${demoSlot}).`)
                }
                className="w-full rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                Schedule Reattempt
              </button>
            </div>

            {/* Address update */}
            <div className="rounded-lg border border-indigo-100 bg-white p-3.5 space-y-2">
              <p className="text-xs font-semibold text-slate-800">Update Address (Mock Pincode Check)</p>
              <input
                type="text"
                value={demoLine1}
                onChange={(e) => setDemoLine1(e.target.value)}
                placeholder="Address line 1"
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={demoCity}
                  onChange={(e) => setDemoCity(e.target.value)}
                  placeholder="City"
                  className="flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
                />
                <input
                  type="text"
                  value={demoPincode}
                  onChange={(e) => setDemoPincode(e.target.value)}
                  placeholder="Pincode"
                  className="w-24 rounded border border-slate-300 px-2 py-1 text-xs font-mono"
                />
              </div>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() =>
                  handleDemoAction(
                    'address_update',
                    { line1: demoLine1, city: demoCity, pincode: demoPincode },
                    `Mock address updated to pincode ${demoPincode}.`
                  )
                }
                className="w-full rounded bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
              >
                Validate &amp; Update Address
              </button>
            </div>

            {/* Status / Prepaid / RTO / Opt-Out */}
            <div className="rounded-lg border border-indigo-100 bg-white p-3.5 space-y-2">
              <p className="text-xs font-semibold text-slate-800">Payment, RTO, Opt-Out &amp; Status</p>
              <div className="flex gap-2">
                <select
                  value={demoStatus}
                  onChange={(e) => setDemoStatus(e.target.value)}
                  className="flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
                >
                  <option value="open">Open</option>
                  <option value="ndr">NDR</option>
                  <option value="REATTEMPT_SCHEDULED">Reattempt Scheduled</option>
                  <option value="RTO">RTO</option>
                </select>
                <button
                  type="button"
                  disabled={demoBusy}
                  onClick={() => handleDemoAction('status_change', { status: demoStatus }, `Demo status changed to ${demoStatus}.`)}
                  className="rounded border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                >
                  Set
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                <button
                  type="button"
                  disabled={demoBusy}
                  onClick={() => handleDemoAction('prepaid', { mode: 'prepaid' }, 'Mock payment mode switched to Prepaid (mock link generated).')}
                  className="flex-1 rounded border border-teal-300 bg-teal-50 px-2 py-1.5 text-[11px] font-medium text-teal-800 hover:bg-teal-100 disabled:opacity-50"
                >
                  Switch Prepaid
                </button>
                <button
                  type="button"
                  disabled={demoBusy}
                  onClick={() => handleDemoAction('rto', { reason: demoRtoReason }, 'Mock RTO confirmed in sandbox TMS.')}
                  className="flex-1 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                >
                  Confirm RTO
                </button>
                <button
                  type="button"
                  disabled={demoBusy}
                  onClick={() => handleDemoAction('opt_out', {}, 'Customer opted out (STOP) in demo sandbox.')}
                  className="flex-1 rounded border border-rose-300 bg-rose-50 px-2 py-1.5 text-[11px] font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                >
                  Opt-Out
                </button>
              </div>
              <input
                type="text"
                value={demoRtoReason}
                onChange={(e) => setDemoRtoReason(e.target.value)}
                placeholder="RTO reason"
                className="w-full rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600"
              />
            </div>
          </div>
        </section>
      )}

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
