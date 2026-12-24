const IST_TIMEZONE = 'Asia/Kolkata';
const ALLOWED_SLOTS = new Set(['morning', 'afternoon', 'evening']);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Returns YYYY-MM-DD for a Date object in Indian Standard Time (Asia/Kolkata).
 */
export function formatDateInIST(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

/**
 * Parses a YYYY-MM-DD calendar date into UTC midnight for safe day-diff & weekday math.
 */
function parseCalendarDate(dateStr) {
  if (typeof dateStr !== 'string' || !DATE_PATTERN.test(dateStr)) {
    return null;
  }
  const [year, month, day] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt;
}

export function isSundayDateString(dateStr) {
  const dt = parseCalendarDate(dateStr);
  return dt ? dt.getUTCDay() === 0 : false;
}

/**
 * Validates re-attempt date and slot against Dellivery rules:
 * - Date must be YYYY-MM-DD in IST
 * - Window: today through 3 calendar days ahead (0 <= diff <= 3)
 * - Sundays are not allowed
 * - Slot must be morning | afternoon | evening
 */
export function validateReattemptSchedule({ date, slot }, now = new Date()) {
  const errors = [];

  if (!ALLOWED_SLOTS.has(slot)) {
    errors.push(`Invalid slot "${slot}". Allowed values: morning, afternoon, evening.`);
  }

  const target = parseCalendarDate(date);
  if (!target) {
    errors.push(`Invalid date "${date}". Expected format: YYYY-MM-DD.`);
    return { valid: false, errors };
  }

  const todayIstStr = formatDateInIST(now);
  const todayUtc = parseCalendarDate(todayIstStr);
  const diffDays = Math.round((target.getTime() - todayUtc.getTime()) / (24 * 60 * 60 * 1000));

  if (diffDays < 0 || diffDays > 3) {
    errors.push(
      `Date "${date}" is outside the allowed IST window (${todayIstStr} through +3 days).`
    );
  }

  if (target.getUTCDay() === 0) {
    errors.push(`Date "${date}" is a Sunday. Sunday delivery re-attempts are not allowed.`);
  }

  return {
    valid: errors.length === 0,
    errors,
    todayIst: todayIstStr,
    diffDays,
  };
}

export function validatePincodeFormat(pincode) {
  return typeof pincode === 'string' && /^\d{6}$/.test(pincode.trim());
}
