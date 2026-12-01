// FILE PATH: frontend/src/pages/purchases/common.jsx
import { useState, useEffect } from 'react';
import { Input, Select, DatePicker } from '../../components/ui';
import { useLanguage } from '../../contexts/LanguageContext';
import { useStore } from '../../contexts/StoreContext';
import { supplierService, productService } from '../../services/api';
import { t } from '../../utils/i18n';
import { formatDateOnly } from '../../utils/formatDateLocalized';

const TONES = { green: 'bg-green-100 text-green-800 border border-green-300', red: 'bg-red-100 text-red-800 border border-red-300', amber: 'bg-amber-100 text-amber-800 border border-amber-300', gray: 'bg-gray-100 text-gray-700 border border-gray-300', blue: 'bg-blue-100 text-blue-800 border border-blue-300' };
const TONE_OF = { approved: 'green', received: 'green', paid: 'green', passed: 'green', completed: 'green', active: 'green', credited: 'green',
  pending_approval: 'amber', pending_inspection: 'amber', partially_received: 'amber', partial: 'amber', pending: 'amber', draft: 'gray', unpaid: 'red', overdue: 'red',
  cancelled: 'red', canceled: 'red', rejected: 'red', failed: 'red', shipped: 'blue', received_by_supplier: 'blue' };

/** One status chip for every purchasing screen (same colours everywhere). */
export const PStatus = ({ value }) => {
  const { lang } = useLanguage();
  if (!value) return <span className="text-gray-400">—</span>;
  const k = String(value).toLowerCase();
  return <span className={`px-2 py-0.5 rounded text-xs font-medium whitespace-nowrap ${TONES[TONE_OF[k] || 'gray']}`}>{t(k, lang)}</span>;
};

/** Loads a whole paged list (suppliers, products) so pickers can search instantly. */
const loadAll = async (fetchPage, max = 60) => {
  const all = []; let page = 1; let pages = 1;
  do { const r = await fetchPage(page); all.push(...r.data); pages = r.pagination.totalPages; page += 1; } while (page <= pages && page <= max);
  return all;
};
export const useSuppliers = () => {
  const { currentStore } = useStore(); const [rows, setRows] = useState([]);
  useEffect(() => { if (currentStore?.id) loadAll((page) => supplierService.getAll({ page, limit: 100 })).then(setRows).catch(() => setRows([])); }, [currentStore?.id]);
  return rows;
};
export const useAllProducts = (enabled = true, reloadToken = 0) => {
  const { currentStore } = useStore(); const [rows, setRows] = useState([]);
  useEffect(() => {
    if (!enabled || !currentStore?.id) { setRows([]); return undefined; }
    let live = true;
    loadAll((page) => productService.getAll({ page, limit: 100 })).then((list) => { if (live) setRows(list); }).catch(() => { if (live) setRows([]); });
    return () => { live = false; };
  }, [currentStore?.id, enabled, reloadToken]);
  return rows;
};

/** Search + status + supplier + date range, the same layout on every purchasing list. */
export function PFilters({ list, statusOptions, statusKey = 'status', suppliers }) {
  const { lang } = useLanguage();
  const f = list.filters;
  return (
    <div className="bg-white p-4 rounded shadow grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
      <Input value={list.searchText} onChange={(e) => list.setFilter('search', e.target.value)} placeholder={t('ui_search_placeholder', lang)} aria-label={t('search', lang)} />
      {statusOptions && <Select value={f[statusKey] || ''} onChange={(e) => list.setFilter(statusKey, e.target.value)} options={[{ value: '', label: t('all', lang) }, ...statusOptions.map((o) => ({ value: o, label: t(o, lang) }))]} />}
      {suppliers && <Select searchable value={f.supplier_id || ''} onChange={(e) => list.setFilter('supplier_id', e.target.value)} options={[{ value: '', label: t('all_suppliers', lang) }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))]} />}
      <DatePicker value={f.from_date || ''} onChange={(e) => list.setFilter('from_date', e.target.value)} placeholder={t('start_date', lang)} />
      <DatePicker align="right" value={f.to_date || ''} onChange={(e) => list.setFilter('to_date', e.target.value)} placeholder={t('end_date', lang)} />
    </div>
  );
}

/** A fetcher for useServerList from one of the purchaseService lists. */
export const listFetcher = (service, extraKeys = []) => async ({ page, limit, search, status, supplier_id, from_date, to_date, ...rest }) =>
  service.list({ page, limit, search: search || undefined, status: status || undefined, supplier_id: supplier_id || undefined, from_date: from_date || undefined, to_date: to_date || undefined, ...Object.fromEntries(extraKeys.map((k) => [k, rest[k] || undefined])) });

export const dateOnly = (v, settings) => {
  if (!v) return '';
  if (settings && typeof settings === 'object') return formatDateOnly(v, settings);
  return String(v).slice(0, 10);
};
export const num = (v) => Number(v) || 0;
export const INITIAL = { search: '', status: '', supplier_id: '', from_date: '', to_date: '' };

export const Dl = ({ items }) => (
  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
    {items.filter((row) => row).map(([k, v]) => (
      <div key={k} className="rounded-md bg-gray-50 px-3 py-2.5 text-left min-w-0">
        <p className="text-[11px] uppercase tracking-wide text-gray-400">{k}</p>
        <div className="text-sm font-medium text-gray-900 mt-0.5 break-words">{v || '—'}</div>
      </div>
    ))}
  </div>
);
