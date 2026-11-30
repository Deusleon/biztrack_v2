// Africa/Dar es Salaam (UTC+3, no daylight saving). Dates and times on screen
// use this zone even when the browser or the server is set to another zone.
export const BUSINESS_TIMEZONE = 'Africa/Dar_es_Salaam';

const pad = (n) => String(n).padStart(2, '0');

/** Year, month (1–12), day, hour, minute, second in Dar es Salaam. */
export function businessParts(input = new Date()) {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const bag = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== 'literal') bag[part.type] = part.value;
  }
  let hour = Number(bag.hour);
  if (hour === 24) hour = 0;
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    hour,
    minute: Number(bag.minute),
    second: Number(bag.second),
  };
}

/** A chosen calendar day (YYYY-MM-DD) stays that day. A timestamp becomes the Dar day. */
export function resolveParts(input) {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    const [year, month, day] = input.trim().split('-').map(Number);
    return { year, month, day, hour: 0, minute: 0, second: 0 };
  }
  return businessParts(input);
}

export function businessToday() {
  return businessParts(new Date());
}

export function calendarDay(input) {
  if (input === null || input === undefined || input === '') return '';
  const parts = resolveParts(input);
  if (!parts) return String(input).slice(0, 10);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

export function addCalendarDays(ymd, days) {
  const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  return `${utc.getUTCFullYear()}-${pad(utc.getUTCMonth() + 1)}-${pad(utc.getUTCDate())}`;
}

/** 0 = Sunday … 6 = Saturday, in Dar es Salaam. */
export function businessWeekday(input = new Date()) {
  const date = input instanceof Date ? input : new Date(input);
  const name = new Intl.DateTimeFormat('en-US', { timeZone: BUSINESS_TIMEZONE, weekday: 'short' }).format(date);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
}

export function formatBusinessDateTime(input) {
  const parts = businessParts(input);
  if (!parts) return '';
  return `${pad(parts.day)}/${pad(parts.month)}/${parts.year} ${pad(parts.hour)}:${pad(parts.minute)}`;
}
