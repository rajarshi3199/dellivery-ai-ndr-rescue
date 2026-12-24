import { useCallback, useEffect, useState } from 'react';
import { ArrowUpDown, Search } from 'lucide-react';
import { getShipments, getShipmentTimeline } from '../services/platformApi.js';
import { extractApiError } from '../services/apiClient.js';
import usePolling from '../hooks/usePolling.js';
import TimelineView from '../components/TimelineView.jsx';

const ACTORS = [
  { key: 'all', label: 'All Sources' },
  { key: 'customer', label: 'Customer' },
  { key: 'ai_agent', label: 'AI Agent' },
  { key: 'tms', label: 'TMS' },
  { key: 'operator', label: 'Operator' },
];

export default function TimelinePage() {
  const [recentAwbs, setRecentAwbs] = useState([]);
  const [searchInput, setSearchInput] = useState('');
  const [selectedAwb, setSelectedAwb] = useState('');
  const [order, setOrder] = useState('asc');
  const [actorFilter, setActorFilter] = useState('all');
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    getShipments({ limit: 10 })
      .then((res) => {
        const list = (res.data || []).map((r) => r.awb);
        setRecentAwbs(list);
        if (list.length > 0 && !selectedAwb) {
          setSelectedAwb(list[0]);
          setSearchInput(list[0]);
        }
      })
      .catch(() => {});
  }, []);

  const loadTimeline = useCallback(async () => {
    if (!selectedAwb) return;
    setLoading(true);
    try {
      const res = await getShipmentTimeline(selectedAwb, { order });
      setEvents(res.events || []);
      setError('');
    } catch (err) {
      setEvents([]);
      setError(extractApiError(err));
    } finally {
      setLoading(false);
    }
  }, [selectedAwb, order]);

  useEffect(() => {
    loadTimeline();
  }, [loadTimeline]);

  usePolling(loadTimeline, 15000, Boolean(selectedAwb));

  const visibleEvents =
    actorFilter === 'all'
      ? events
      : events.filter((ev) => (ev.actor || ev.source) === actorFilter);

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs space-y-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (searchInput.trim()) setSelectedAwb(searchInput.trim());
          }}
          className="flex flex-wrap gap-2"
        >
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Enter AWB to inspect timeline..."
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm font-mono focus:border-teal-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            Load Timeline
          </button>
          <button
            type="button"
            onClick={() => setOrder((o) => (o === 'asc' ? 'desc' : 'asc'))}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
            {order === 'asc' ? 'Oldest First' : 'Newest First'}
          </button>
        </form>

        {recentAwbs.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500">Recent:</span>
            {recentAwbs.slice(0, 6).map((awb) => (
              <button
                key={awb}
                type="button"
                onClick={() => {
                  setSelectedAwb(awb);
                  setSearchInput(awb);
                }}
                className={`rounded-md border px-2 py-0.5 font-mono transition ${
                  selectedAwb === awb
                    ? 'border-teal-500 bg-teal-50 text-teal-800'
                    : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                }`}
              >
                {awb}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {ACTORS.map((a) => (
            <button
              key={a.key}
              type="button"
              onClick={() => setActorFilter(a.key)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                actorFilter === a.key
                  ? 'bg-teal-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </div>
      )}

      {loading && events.length === 0 ? (
        <div className="h-40 animate-pulse rounded-xl border border-slate-200 bg-white" />
      ) : (
        <TimelineView events={visibleEvents} />
      )}
    </div>
  );
}
