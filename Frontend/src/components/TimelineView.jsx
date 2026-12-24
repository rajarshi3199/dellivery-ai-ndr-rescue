import { useState } from 'react';
import { Bot, CheckCircle2, ChevronDown, ChevronUp, Cpu, User, UserCog, XCircle } from 'lucide-react';
import { formatIST, formatUTC, humanizeLabel } from '../utils/formatTime.js';
import StatusBadge from './StatusBadge.jsx';

const ACTOR_STYLES = {
  customer: { icon: User, bg: 'bg-sky-100 text-sky-700', label: 'Customer' },
  ai_agent: { icon: Bot, bg: 'bg-teal-100 text-teal-700', label: 'AI Agent' },
  tms: { icon: Cpu, bg: 'bg-slate-200 text-slate-700', label: 'TMS' },
  operator: { icon: UserCog, bg: 'bg-indigo-100 text-indigo-700', label: 'Operator' },
};

export default function TimelineView({ events = [], compact = false }) {
  const [expanded, setExpanded] = useState({});

  if (!events.length) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
        No timeline events recorded yet.
      </div>
    );
  }

  return (
    <ol className="relative space-y-4 border-l-2 border-slate-200 pl-6">
      {events.map((ev, index) => {
        const actorKey = ev.actor || (['customer', 'ai_agent', 'tms', 'operator'].includes(ev.source) ? ev.source : 'tms');
        const meta = ACTOR_STYLES[actorKey] || ACTOR_STYLES.tms;
        const Icon =
          ev.eventType === 'tms_writeback_succeeded'
            ? CheckCircle2
            : ev.eventType === 'tms_writeback_failed'
              ? XCircle
              : meta.icon;
        const id = ev._id || ev.dedupeKey || String(index);
        const isOpen = Boolean(expanded[id]);
        const hasDetails = ev.details && Object.keys(ev.details).length > 0;

        return (
          <li key={id} className="relative">
            <span
              className={`absolute -left-[35px] flex h-7 w-7 items-center justify-center rounded-full ring-4 ring-slate-50 ${
                ev.eventType === 'tms_writeback_succeeded'
                  ? 'bg-emerald-100 text-emerald-700'
                  : ev.eventType === 'tms_writeback_failed'
                    ? 'bg-rose-100 text-rose-700'
                    : meta.bg
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
            </span>

            <div className={`rounded-xl border border-slate-200 bg-white ${compact ? 'p-3' : 'p-4'} shadow-xs`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900">
                    {humanizeLabel(ev.eventType)}
                  </span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-600">
                    {meta.label}
                  </span>
                  {ev.status && <StatusBadge value={ev.status} />}
                </div>
                <time
                  title={`UTC: ${formatUTC(ev.occurredAt || ev.createdAt)}`}
                  className="text-xs text-slate-500 tabular-nums"
                >
                  {formatIST(ev.occurredAt || ev.createdAt, { withSeconds: true })}
                </time>
              </div>

              {(ev.conversationId || ev.tmsActionId) && (
                <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] text-slate-500">
                  {ev.conversationId && <span>Conv: <code className="font-mono">{ev.conversationId}</code></span>}
                  {ev.tmsActionId && <span>TMS Action: <code className="font-mono">{ev.tmsActionId}</code></span>}
                </div>
              )}

              {hasDetails && (
                <div className="mt-2">
                  <button
                    type="button"
                    onClick={() => setExpanded((prev) => ({ ...prev, [id]: !prev[id] }))}
                    className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800"
                  >
                    {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    {isOpen ? 'Hide details' : 'View details'}
                  </button>
                  {isOpen && (
                    <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-900 p-3 text-[11px] leading-relaxed text-slate-100">
                      {JSON.stringify(ev.details, null, 2)}
                    </pre>
                  )}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
