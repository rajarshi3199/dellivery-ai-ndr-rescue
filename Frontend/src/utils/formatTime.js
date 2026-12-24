const IST_TZ = 'Asia/Kolkata';

export function formatIST(isoOrDate, { withSeconds = false } = {}) {
  if (!isoOrDate) return '—';
  const dt = new Date(isoOrDate);
  if (Number.isNaN(dt.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TZ,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
    hour12: true,
  }).format(dt) + ' IST';
}

export function formatShortISTTime(isoOrDate) {
  if (!isoOrDate) return '';
  const dt = new Date(isoOrDate);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(dt);
}

export function formatUTC(isoOrDate) {
  if (!isoOrDate) return '';
  const dt = new Date(isoOrDate);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toISOString();
}

export function humanizeLabel(value) {
  if (!value) return '—';
  return String(value)
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatLanguageLabel(lang) {
  const map = {
    en: 'English',
    hi: 'Hindi',
    hinglish: 'Hinglish',
    ta: 'Tamil',
  };
  return map[String(lang || '').toLowerCase()] || humanizeLabel(lang);
}
