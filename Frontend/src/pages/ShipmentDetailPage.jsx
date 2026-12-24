import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, MessageSquareText, RefreshCw } from 'lucide-react';
import { getShipmentDetail, getShipmentTimeline } from '../services/platformApi.js';
import { extractApiError } from '../services/apiClient.js';
import StatusBadge from '../components/StatusBadge.jsx';
import TimelineView from '../components/TimelineView.jsx';
import { formatIST, formatLanguageLabel, humanizeLabel } from '../utils/formatTime.js';

export default function ShipmentDetailPage() {
  const { awb } = useParams();
  const [detail, setDetail] = useState(null);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(
    async ({ refresh = false } = {}) => {
      try {
        if (refresh) setRefreshing(true);
        const [d, tl] = await Promise.all([
          getShipmentDetail(awb, { refresh }),
          getShipmentTimeline(awb, { order: 'asc', refresh: false }),
        ]);
        setDetail(d.data);
        setEvents(tl.events || []);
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

      <section className="space-y-4">
        <h3 className="text-base font-semibold text-slate-900">Append-Only Shipment Timeline</h3>
        <TimelineView events={events} />
      </section>
    </div>
  );
}
