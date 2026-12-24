import { humanizeLabel } from '../utils/formatTime.js';

const BADGE_STYLES = {
  resolved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  succeeded: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  serviceable: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  reattempt_scheduled: 'bg-teal-50 text-teal-700 border-teal-200',
  answered: 'bg-teal-50 text-teal-700 border-teal-200',
  active: 'bg-teal-50 text-teal-700 border-teal-200',
  open: 'bg-sky-50 text-sky-700 border-sky-200',
  initiated: 'bg-sky-50 text-sky-700 border-sky-200',
  ringing: 'bg-sky-50 text-sky-700 border-sky-200',
  ndr: 'bg-amber-50 text-amber-800 border-amber-200',
  no_answer: 'bg-amber-50 text-amber-800 border-amber-200',
  awaiting_confirmation: 'bg-amber-50 text-amber-800 border-amber-200',
  human_takeover: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  escalated_to_ops: 'bg-orange-50 text-orange-800 border-orange-200',
  busy: 'bg-orange-50 text-orange-800 border-orange-200',
  closed_politely: 'bg-slate-100 text-slate-700 border-slate-300',
  closed: 'bg-slate-100 text-slate-600 border-slate-200',
  opted_out: 'bg-rose-50 text-rose-700 border-rose-200',
  failed: 'bg-rose-50 text-rose-700 border-rose-200',
  ambiguous: 'bg-orange-50 text-orange-800 border-orange-200',
  unserviceable: 'bg-rose-50 text-rose-700 border-rose-200',
  invalid_format: 'bg-rose-50 text-rose-700 border-rose-200',
  rto: 'bg-rose-50 text-rose-700 border-rose-200',
  prepaid: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cod: 'bg-slate-100 text-slate-700 border-slate-200',
};

export default function StatusBadge({ value, label = null }) {
  if (!value) {
    return <span className="text-xs text-slate-400">—</span>;
  }
  const key = String(value).trim().toLowerCase();
  const style = BADGE_STYLES[key] || 'bg-slate-100 text-slate-700 border-slate-200';
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium ${style}`}
    >
      {label || humanizeLabel(value)}
    </span>
  );
}
