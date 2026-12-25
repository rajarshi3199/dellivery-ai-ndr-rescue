import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ChevronLeft, ChevronRight, MessageSquarePlus, RefreshCw, Search } from 'lucide-react';
import { getShipments, startConversation } from '../services/platformApi.js';
import { extractApiError } from '../services/apiClient.js';
import { useAuth } from '../context/AuthContext.jsx';
import usePolling from '../hooks/usePolling.js';
import StatusBadge from '../components/StatusBadge.jsx';
import { formatIST, formatLanguageLabel, humanizeLabel } from '../utils/formatTime.js';

const INITIAL_FILTERS = {
  search: '',
  failureReason: '',
  shipmentStatus: '',
  language: '',
  paymentMode: '',
  conversationStatus: '',
  from: '',
  to: '',
};

export default function ShipmentsPage() {
  const { promptSignIn } = useAuth();
  const [filters, setFilters] = useState(INITIAL_FILTERS);
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 25, total: 0, totalPages: 0 });
  const [loading, setLoading] = useState(true);
  const [startingAwb, setStartingAwb] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      const res = await getShipments({ ...filters, page, limit: 25 });
      if (seq !== requestSeqRef.current) return;
      setRows(res.data || []);
      setPagination(res.pagination || { page: 1, limit: 25, total: 0, totalPages: 0 });
      setError('');
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (err?.response?.status === 401) promptSignIn('Sign in to view shipments.', err);
      setError(extractApiError(err));
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [filters, page, promptSignIn]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  usePolling(load, 20000, true);

  const updateFilter = (key, value) => {
    setPage(1);
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  const handleStartConversation = async (awb) => {
    setStartingAwb(awb);
    setNotice('');
    setError('');
    try {
      await startConversation(awb);
      setNotice(`AI conversation started for ${awb}.`);
      await load();
    } catch (err) {
      setError(extractApiError(err));
    } finally {
      setStartingAwb(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Search & Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              placeholder="Search AWB..."
              value={filters.search}
              onChange={(e) => updateFilter('search', e.target.value)}
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 focus:outline-none"
            />
          </div>

          <select
            value={filters.failureReason}
            onChange={(e) => updateFilter('failureReason', e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
          >
            <option value="">All failure reasons</option>
            <option value="CUSTOMER_NOT_REACHABLE">Customer Not Reachable</option>
            <option value="ADDRESS_ISSUE">Address Issue</option>
            <option value="COD_NOT_READY">COD Not Ready</option>
            <option value="CUSTOMER_REFUSED">Customer Refused</option>
            <option value="FUTURE_DELIVERY_REQUESTED">Future Delivery Requested</option>
          </select>

          <select
            value={filters.language}
            onChange={(e) => updateFilter('language', e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
          >
            <option value="">All languages</option>
            <option value="en">English</option>
            <option value="hi">Hindi</option>
            <option value="hinglish">Hinglish</option>
            <option value="ta">Tamil</option>
          </select>

          <select
            value={filters.paymentMode}
            onChange={(e) => updateFilter('paymentMode', e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
          >
            <option value="">All payment modes</option>
            <option value="COD">COD</option>
            <option value="PREPAID">Prepaid</option>
          </select>

          <select
            value={filters.shipmentStatus}
            onChange={(e) => updateFilter('shipmentStatus', e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
          >
            <option value="">All shipment statuses</option>
            <option value="open">Open</option>
            <option value="NDR">NDR</option>
            <option value="REATTEMPT_SCHEDULED">Reattempt Scheduled</option>
            <option value="RTO">RTO</option>
          </select>

          <select
            value={filters.conversationStatus}
            onChange={(e) => updateFilter('conversationStatus', e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
          >
            <option value="">All conversation statuses</option>
            <option value="active">Active</option>
            <option value="awaiting_confirmation">Awaiting Confirmation</option>
            <option value="human_takeover">Human Takeover</option>
            <option value="resolved">Resolved</option>
            <option value="escalated_to_ops">Escalated to Ops</option>
            <option value="closed_politely">Closed Politely</option>
            <option value="opted_out">Opted Out</option>
          </select>

          <input
            type="date"
            value={filters.from}
            onChange={(e) => updateFilter('from', e.target.value)}
            aria-label="From date"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
          />

          <div className="flex gap-2">
            <input
              type="date"
              value={filters.to}
              onChange={(e) => updateFilter('to', e.target.value)}
              aria-label="To date"
              className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setFilters(INITIAL_FILTERS);
                setPage(1);
              }}
              className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Reset
            </button>
          </div>
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2 text-xs font-medium text-teal-800">
          {notice}
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-3">AWB</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Failure Reason</th>
                <th className="px-4 py-3">Language</th>
                <th className="px-4 py-3">Payment</th>
                <th className="px-4 py-3">Shipment</th>
                <th className="px-4 py-3">Conversation</th>
                <th className="px-4 py-3">Last Updated</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-sm text-slate-400">
                    Loading shipments...
                  </td>
                </tr>
              )}
              {!loading && rows.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-sm text-slate-500">
                    No shipments match the current filters.
                  </td>
                </tr>
              )}
              {!loading &&
                rows.map((row) => (
                  <tr key={row.awb} className="hover:bg-slate-50/80">
                    <td className="px-4 py-3 font-mono text-xs font-semibold">
                      <Link
                        to={`/shipments/${encodeURIComponent(row.awb)}`}
                        className="text-teal-700 hover:text-teal-900 hover:underline"
                      >
                        {row.awb}
                      </Link>
                      {row.brand && <div className="font-sans text-[11px] font-normal text-slate-400">{row.brand}</div>}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {row.customerNameMasked || '—'}
                      {row.city && <div className="text-[11px] text-slate-400">{row.city}</div>}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {humanizeLabel(row.failureReason)}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {row.language ? formatLanguageLabel(row.language) : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge value={row.paymentMode} />
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge value={row.optedOut ? 'opted_out' : row.status || row.ndrStatus} />
                    </td>
                    <td className="px-4 py-3">
                      {row.latestConversation ? (
                        <StatusBadge value={row.latestConversation.status} />
                      ) : (
                        <span className="text-xs text-slate-400">Not started</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500 tabular-nums">
                      {formatIST(row.lastSyncedAt || row.updatedAt)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      {row.latestConversation ? (
                        <Link
                          to={`/conversations/${row.latestConversation.id}`}
                          className="inline-flex items-center rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          Open Chat
                        </Link>
                      ) : (
                        <button
                          type="button"
                          disabled={startingAwb === row.awb || row.optedOut}
                          onClick={() => handleStartConversation(row.awb)}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
                        >
                          {startingAwb === row.awb ? (
                            <RefreshCw className="h-3 w-3 animate-spin" />
                          ) : (
                            <MessageSquarePlus className="h-3 w-3" />
                          )}
                          Contact
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
          <span>
            Showing <strong>{rows.length}</strong> of <strong>{pagination.total}</strong> shipments
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </button>
            <span className="tabular-nums">
              Page {pagination.page} of {Math.max(1, pagination.totalPages)}
            </span>
            <button
              type="button"
              disabled={page >= pagination.totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-40"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
