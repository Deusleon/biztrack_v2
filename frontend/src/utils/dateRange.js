/**
 * Report periods use the Dar es Salaam calendar day, not the browser's zone
 * and not the server's zone. Start is 00:00 and end is 23:59 on those days.
 * Period values: today, yesterday, last7days, thismonth, lastmonth, thisyear, custom
 */
import { addCalendarDays, businessToday, businessWeekday } from './businessTime';

const pad = (n) => String(n).padStart(2, '0');

const todayYmd = () => {
  const t = businessToday();
  return `${t.year}-${pad(t.month)}-${pad(t.day)}`;
};

const startOf = (ymd) => `${ymd}T00:00:00`;
const endOf = (ymd) => `${ymd}T23:59:00`;

export const getDateRangeFromPeriod = (period) => {
  const today = todayYmd();

  switch (period) {
    case 'today':
      return { startDate: startOf(today), endDate: endOf(today) };

    case 'yesterday': {
      const d = addCalendarDays(today, -1);
      return { startDate: startOf(d), endDate: endOf(d) };
    }

    case 'last7days':
      return { startDate: startOf(addCalendarDays(today, -6)), endDate: endOf(today) };

    case 'thismonth':
      return { startDate: startOf(`${today.slice(0, 8)}01`), endDate: endOf(today) };

    case 'lastmonth': {
      const firstThis = `${today.slice(0, 8)}01`;
      const lastPrev = addCalendarDays(firstThis, -1);
      return { startDate: startOf(`${lastPrev.slice(0, 8)}01`), endDate: endOf(lastPrev) };
    }

    case 'thisyear':
      return { startDate: startOf(`${today.slice(0, 4)}-01-01`), endDate: endOf(`${today.slice(0, 4)}-12-31`) };

    case 'thisweek': {
      const back = (businessWeekday() + 6) % 7;
      return { startDate: startOf(addCalendarDays(today, -back)), endDate: endOf(today) };
    }

    default:
      return { startDate: startOf(today), endDate: endOf(today) };
  }
};

/** Date-only range for report filters. `custom` (and an empty setting) returns null so the page keeps the dates the person picked. */
export const reportDates = (period) => {
  const key = String(period || '').trim().toLowerCase();
  if (!key || key === 'custom') return null;
  const range = getDateRangeFromPeriod(key);
  return {
    startDate: String(range.startDate).slice(0, 10),
    endDate: String(range.endDate).slice(0, 10),
  };
};

const PRESET_KEYS = {
  today: 'today',
  yesterday: 'yesterday',
  this_week: 'thisweek',
  this_month: 'thismonth',
  last_month: 'lastmonth',
  this_year: 'thisyear',
};

/** [start, end] as YYYY-MM-DD for the report page presets. */
export const presetRange = (key) => {
  const range = reportDates(PRESET_KEYS[key] || 'today');
  return [range.startDate, range.endDate];
};
