// FILE PATH: frontend/src/pages/Dashboard.jsx
import { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import MainLayout from '../components/MainLayout';
import DashboardAiCards from '../components/DashboardAiCards';
import DefaultDashboard from './DefaultDashboard';
import { useAuth } from '../contexts/AuthContext';
import { useStore } from '../contexts/StoreContext';
import { useToast } from '../contexts/ToastContext';
import { useLanguage } from '../contexts/LanguageContext';
import { useStoreSettings } from '../hooks/useStoreSettings';
import useLiveRefresh from '../hooks/useLiveRefresh';
import { dashboardService } from '../services/api';
import { Button, Loader } from '../components/ui';
import { formatCurrency } from '../utils/numberUtils';
import { formatDateOnly } from '../utils/formatDateLocalized';
import { businessParts } from '../utils/businessTime';
import { t } from '../utils/i18n';

const num = (v) => Number(v) || 0;
const pct = (now, before) => (num(before) === 0 ? (num(now) > 0 ? 100 : 0) : ((num(now) - num(before)) / num(before)) * 100);
const profitOf = (s = {}) => num(s.revenue) - num(s.cogs) - num(s.expenses);

function Kpi({ title, value, sub, change, to }) {
  const body = (
    <div className="bg-white p-5 rounded shadow h-full">
      <p className="text-sm text-gray-500 text-left">{title}</p>
      <p className="text-2xl font-bold text-gray-900 text-left mt-1">{value}</p>
      <div className="flex items-center justify-between mt-1 text-xs">
        <span className="text-gray-500">{sub}</span>
        {change !== undefined && <span className={change >= 0 ? 'text-green-600' : 'text-red-600'}>{change >= 0 ? '▲' : '▼'} {Math.abs(change).toFixed(0)}%</span>}
      </div>
    </div>
  );
  return to ? <Link to={to} className="block h-full hover:opacity-90">{body}</Link> : body;
}

const QUICK = [
  { label: 'invoice_sale', to: '/sales/invoice', permission: 'create_invoice' },
  { label: 'day_report', to: '/reports/day-report', permission: 'view_sales_reports' },
  { label: 'products', to: '/inventory/products', permission: 'view_products' },
  { label: 'customers', to: '/sales/customers', permission: 'view_customers' },
  { label: 'purchase_orders', to: '/purchases/orders', permission: 'view_purchase_orders' },
  { label: 'expenses', to: '/expenses', permission: 'view_expenses' },
  { label: 'sales_reports', to: '/reports/sales', permission: 'view_sales_reports' },
];

export default function Dashboard() {
  const { user, can } = useAuth();
  const { currentStore } = useStore();
  const { showError } = useToast();
  const { lang } = useLanguage();
  const { settings } = useStoreSettings();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);

  const money = (v) => formatCurrency(num(v), settings);

  // The money dashboard is view_dashboard only. Sales history or reports do not open it.
  const canSeeStats = can('view_dashboard');

  const load = useCallback(async () => {
    if (!canSeeStats) { setLoading(false); return; }
    try { setLoading(true); const res = await dashboardService.getStats(); setStats(res.data); }
    catch (err) { showError(err.message); }
    finally { setLoading(false); }
  }, [canSeeStats, currentStore?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);
  useLiveRefresh(['newSale', 'saleCreated', 'saleUpdated', 'expenseCreated'], load);

  const hour = businessParts().hour;
  const greeting = hour < 12 ? t('good_morning', lang) : hour < 17 ? t('good_afternoon', lang) : t('good_evening', lang);
  const quick = QUICK.filter((q) => can(q.permission));

  const today = stats?.todayStats || {}; const yesterday = stats?.yesterdayStats || {}; const month = stats?.monthStats || {};
  const todayProfit = profitOf(today);
  const yesterdayProfit = profitOf(yesterday);

  // Chart days arrive as YYYY-MM-DD. Build that calendar day in local time, then apply Settings → Date format.
  const chartDate = useCallback((v) => {
    const m = String(v ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return v ? formatDateOnly(v, settings) : '';
    return formatDateOnly(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0), settings);
  }, [settings]);

  const trend = useMemo(() => (stats?.revenueTrend || []).map((r) => {
    const day = r.day || r.date || r.label;
    return {
      ...r,
      day,
      label: day ? chartDate(day) : (r.label || ''),
      revenue: num(r.revenue ?? r.total ?? r.amount),
    };
  }), [stats?.revenueTrend, chartDate]);

  const monthRows = [
    { label: t('revenue', lang), value: money(month.revenue) },
    { label: t('sales', lang), value: String(num(month.sales_count)) },
    { label: t('expenses', lang), value: money(month.expenses) },
    { label: t('month_profit', lang), value: money(profitOf(month)) },
  ];

  return (
    <MainLayout>
      <div className="space-y-4">
        <div className="page-header flex items-center justify-between flex-wrap gap-3">
          <div className="text-left">
            <h1 className="text-xl font-bold text-gray-900">{greeting}, {user?.name?.split(' ')[0]}</h1>
            <p className="text-sm text-gray-500 mt-0.5">{currentStore?.name}</p>
          </div>
          {canSeeStats && <Button variant="secondary" mobileLabel={t('ui_refresh', lang)} onClick={load} loading={loading}>{t('ui_refresh', lang)}</Button>}
        </div>

        {canSeeStats && loading && !stats && <Loader />}
        {canSeeStats && (!loading || stats) && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <Kpi title={t('todays_sales', lang)} value={money(today.revenue)} sub={`${num(today.sales_count)} ${t('sales', lang)}`} change={pct(today.revenue, yesterday.revenue)} to={can('view_sales_records') ? '/sales/history' : undefined} />
              <Kpi title={t('today_profit', lang)} value={money(todayProfit)} sub={t('today', lang)} change={pct(todayProfit, yesterdayProfit)} to={can('view_sales_reports') ? '/reports/day-report' : undefined} />
              <Kpi title={t('amount_due', lang)} value={money(today.amount_due)} sub={t('today', lang)} to={can('view_debits') ? '/sales/debits' : undefined} />
              <Kpi title={t('expenses', lang)} value={money(month.expenses)} sub={t('this_month', lang)} to={can('view_expenses') ? '/expenses' : undefined} />
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
              <div className="bg-white p-5 rounded shadow xl:col-span-2">
                <h2 className="text-sm font-semibold text-gray-700 text-left mb-3">{t('revenue_trend', lang)}</h2>
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={trend}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
                      <XAxis dataKey="day" tickFormatter={chartDate} tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={8} />
                      <YAxis tick={{ fontSize: 11 }} width={60} tickFormatter={(v) => money(v)} />
                      <Tooltip content={({ active, payload }) => {
                        if (!active || !payload?.length) return null;
                        const day = payload[0]?.payload?.day;
                        return (
                          <div className="bg-white border border-gray-200 rounded shadow-sm px-3 py-2 text-left text-xs">
                            <p className="text-gray-500">{chartDate(day)}</p>
                            <p className="mt-1 text-gray-900"><span className="text-gray-600">{t('revenue', lang)}: </span><span className="font-medium">{money(payload[0].value)}</span></p>
                          </div>
                        );
                      }} />
                      <Line type="monotone" dataKey="revenue" name={t('revenue', lang)} stroke="var(--color-primary)" strokeWidth={2} dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="bg-white p-5 rounded shadow">
                <h2 className="text-sm font-semibold text-gray-700 text-left mb-3">{t('monthly_statistics', lang)}</h2>
                <ul className="divide-y divide-gray-100">
                  {monthRows.map((row) => (
                    <li key={row.label} className="py-2 flex justify-between text-sm gap-3">
                      <span className="text-gray-600">{row.label}</span>
                      <span className="font-medium">{row.value}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white p-5 rounded shadow">
                <div className="flex justify-between items-center mb-3"><h2 className="text-sm font-semibold text-gray-700">{t('ui_recent_sales', lang)}</h2>{can('view_sales_records') && <Link to="/sales/history" className="text-xs text-primary hover:underline">{t('view_all', lang)}</Link>}</div>
                {(stats?.recentSales || []).length === 0 && <p className="text-sm text-gray-400 text-left">{t('ui_nothing_yet', lang)}</p>}
                <ul className="divide-y divide-gray-100">
                  {(stats?.recentSales || []).map((s, i) => (
                    <li key={s.id || i} className="py-2 flex justify-between text-sm"><span className="text-gray-700 truncate">{s.customer_name || s.invoice_number || s.id}</span><span className="font-medium">{money(s.total_amount ?? s.total ?? s.net_amount)}</span></li>
                  ))}
                </ul>
              </div>
              <div className="bg-white p-5 rounded shadow">
                <div className="flex justify-between items-center mb-3"><h2 className="text-sm font-semibold text-gray-700">{t('top_products', lang)}</h2>{can('view_products') && <Link to="/inventory/products" className="text-xs text-primary hover:underline">{t('view_all', lang)}</Link>}</div>
                {(stats?.topProducts || []).length === 0 && <p className="text-sm text-gray-400 text-left">{t('ui_nothing_yet', lang)}</p>}
                <ul className="divide-y divide-gray-100">
                  {(stats?.topProducts || []).map((p, i) => (
                    <li key={p.id || i} className="py-2 flex justify-between text-sm"><span className="text-gray-700 truncate">{p.name || p.product_name}</span><span className="font-medium">{num(p.total_sold ?? p.total_quantity ?? p.quantity ?? p.qty)}</span></li>
                  ))}
                </ul>
              </div>
            </div>
          </>
        )}

        {/* A role without the money figures lands on its own shortcuts page instead of an empty one. */}
        {!canSeeStats && <DefaultDashboard />}

        <DashboardAiCards />

        {canSeeStats && quick.length > 0 && (
          <div className="bg-white p-5 rounded shadow">
            <h2 className="text-sm font-semibold text-gray-700 text-left mb-3">{t('quick_actions', lang)}</h2>
            <div className="flex flex-wrap gap-2">
              {quick.map((q) => <Link key={q.to} to={q.to} className="px-4 py-2 text-sm rounded border border-gray-300 text-gray-700 hover:bg-primary-10 hover:border-primary">{t(q.label, lang)}</Link>)}
            </div>
          </div>
        )}
      </div>
    </MainLayout>
  );
}
