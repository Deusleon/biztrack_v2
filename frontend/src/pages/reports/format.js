// FILE PATH: frontend/src/pages/reports/format.js
import { formatCurrency, formatNumberWithCommas } from '../../utils/numberUtils';
import { t } from '../../utils/i18n';

/** What kind of value a report column holds, from its NAME (every report endpoint uses the same naming). */
export const kindOf = (key) => {
  const k = String(key || '').toLowerCase();
  if (/(^|_)(status|sale_type|adjustment_type|movement_type|payment_method|refund_method|return_reason|reason|condition|batch_status|aging_group|unit)$/.test(k)) return 'label';
  if (/(percentage|margin|rate|percent)$/.test(k) && !/(price|cost)/.test(k)) return 'percent';
  if (/(^|_)(date|created_at|received_at|period)$/.test(k) || k.endsWith('_date')) return 'date';
  if (/(^|_)(phone|number|name|note|notes|batch_number|barcode|mode|supplier_invoice_number|bill_number|reference_number|po_number|grn_number)$/.test(k) || k.endsWith('_number') || k.endsWith('_name') || k.endsWith('_phone') || k === 'discount_mode') return 'text';
  // A day count such as days_outstanding. An amount that only mentions days (over_90_days_amount) stays money.
  if (/(^|_)days($|_)/.test(k) && !/(amount|price|cost|value|paid|balance|worth)/.test(k)) return 'number';
  if (/(amount|price|cost|revenue|profit|loss|value|balance|outstanding|paid|due|payable|worth|expenses|shipping|charges|tax|invoiced|discount|sales|refund|subtotal|purchase)/.test(k) && !/(count|invoices|orders|_qty|quantity|items|days)$/.test(k) && !/^(total_invoices|total_orders|total_suppliers|total_products|total_batches|total_periods|total_days|total_transactions|total_items_sold|total_quantity_sold|total_quantity)$/.test(k)) return 'money';
  // total_cash / total_credit (and cash_paid, credit_due). Invoice counts and cashier headcount stay counts.
  if (/(^|_)(cash|credit)(_|$)/.test(k) && !/(invoice|cashier)/.test(k)) return 'money';
  if (/(^|_)total$/.test(k) && !/(qty|quantity|items|count|stock)/.test(k)) return 'money';
  if (/(quantity|qty|count|invoices|orders|items|stock|days|total_in|total_out|minimum|products|categories|suppliers|batches|periods|transactions|returns|transfers|cashiers|customers|debtors|methods)/.test(k)) return 'number';
  return 'text';
};

// Breakdown fields that repeat a total already on the row, plus timestamps and
// long notes. They made report tables wider than the page.
const EXTRA_HIDDEN = new Set([
  'discount_mode', 'discount_value', 'discount_per_unit', 'discount_percent', 'original_unit_price', 'original_selling_price',
  'created_at', 'updated_at', 'manufacturing_date', 'notes', 'internal_notes', 'tax_rate',
]);
export const hiddenColumn = (k) => k === 'id' || k.endsWith('_id') || k === 'is_unlinked_legacy_row' || k.startsWith('has_') || k.startsWith('is_') || EXTRA_HIDDEN.has(k);

const humanize = (k) => k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
export const labelOf = (key, lang) => { const v = t(key, lang); return v === key ? humanize(key) : v; };

export const formatValue = (key, v, { settings, lang }) => {
  if (v === null || v === undefined || v === '') return '—';
  switch (kindOf(key)) {
    case 'money': return formatCurrency(Number(v) || 0, settings);
    case 'number': return formatNumberWithCommas(Number(v) || 0);
    case 'percent': return `${(Number(v) || 0).toFixed(1)}%`;
    case 'date': return String(v).slice(0, /^\d{4}-\d{2}$/.test(String(v)) ? 7 : 10);
    case 'label': { const x = t(String(v).toLowerCase(), lang); return x === String(v).toLowerCase() ? String(v) : x; }
    default: return String(v);
  }
};

/** Columns for a result: every key of the first rows, minus ids; the order the server gives. */
export const columnsFor = (rows) => {
  const seen = new Set(); const cols = [];
  rows.slice(0, 20).forEach((r) => Object.keys(r).forEach((k) => { if (!seen.has(k) && !hiddenColumn(k)) { seen.add(k); cols.push(k); } }));
  return cols;
};
