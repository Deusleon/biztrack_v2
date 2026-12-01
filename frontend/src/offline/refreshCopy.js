import api from '../utils/api';
import { readSession } from '../utils/sessionStore';
import { REPORT_GROUPS } from '../pages/reports/catalog';
import { presetRange } from '../utils/dateRange';
import { forgetRequest, httpWaitingFor } from './offlineDb';

/** Sends changes that were made from the saved copy, oldest first. A failure stops the line so nothing is skipped. */
export async function replayChanges(storeId) {
  const rows = await httpWaitingFor(storeId);
  for (const row of rows) {
    await api.request({
      method: row.method,
      url: row.url,
      data: row.body,
      params: row.params || undefined,
      headers: { 'X-Offline-Replay': '1', 'X-Store-ID': row.storeId },
    });
    await forgetRequest(row.id);
  }
}

const page = { page: 1, limit: 25, search: '' };

/** Loads the screens' data while the internet is on, so each one can open from the saved copy later. */
export async function refreshCopy() {
  const storeId = readSession('currentStoreId');
  if (!storeId) return;
  const [startDate, endDate] = presetRange('this_month');
  const today = new Date();
  today.setMinutes(today.getMinutes() - today.getTimezoneOffset());
  const date = today.toISOString().slice(0, 10);
  const calls = [
    ['/stores'],
    ['/dashboard/stats'],
    ['/settings'],
    ['/settings/notifications'],
    ['/settings/branding'],
    ['/roles'],
    ['/profile'],
    ['/user/permissions'],
    [`/categories/${storeId}`, page],
    [`/price-categories/${storeId}`],
    [`/customers/${storeId}`, page],
    [`/products/${storeId}`, page],
    [`/suppliers/${storeId}`, page],
    [`/store-users/${storeId}/users`, page],
    ['/expenses', { ...page, category: '', startDate: '', endDate: '' }],
    ['/expenses/categories'],
    ['/payroll/employees', page],
    ['/payroll/runs'],
    ['/sales/history', { ...page, saleType: '', startDate: '', endDate: '' }],
    ['/sales/get-orders', { search: '', status: '', startDate: '', endDate: '' }],
    ['/sales/credit', { ...page, status: '', startDate: '', endDate: '' }],
    ['/sales/returns', { ...page, status: '', startDate: '', endDate: '' }],
    ['/inventory/store-stock', { ...page, search: '', stockFilter: 'all' }],
    ['/inventory/low-stock', { storeId }],
    ['/inventory/adjustments', { ...page, product_id: '', adjustment_type: '', reason: '', startDate: '', endDate: '' }],
    ['/inventory/stock-value-history', { ...page, search: '', priceCategoryId: '', startDate: '', endDate: '' }],
    ['/stock-transfer/history', { ...page, search: '', direction: 'all', status: '', startDate: '', endDate: '' }],
    ['/purchases/orders', page],
    ['/purchases/grn', page],
    ['/purchases/invoices', page],
    ['/purchases/payments', page],
    ['/purchases/returns', page],
    ['/purchases/dashboard'],
    ['/reports/day-report', { date }],
    ['/reports/net-profit', { startDate, endDate }],
  ];
  for (const group of Object.values(REPORT_GROUPS)) {
    for (const report of group.reports || []) {
      const path = report.path || report.paths?.[0]?.[0];
      if (path) calls.push([`/reports${path}`, report.dates === false ? {} : { startDate, endDate }]);
    }
  }
  const queue = calls.map(([url, params]) => () => api.get(url, { params }));
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const job = queue.shift();
      try { await job(); } catch { /* a screen the shop cannot open is skipped */ }
    }
  });
  await Promise.all(workers);
}

/** The installed app keeps every screen's code once it has been downloaded online. */
export function prefetchScreens() {
  const pages = [
    () => import('../pages/Dashboard'),
    () => import('../pages/categories/ProductCategories'),
    () => import('../pages/categories/PriceCategories'),
    () => import('../pages/sales/Customers'),
    () => import('../pages/inventory/Products'),
    () => import('../pages/profile/Profile'),
    () => import('../pages/sales/Invoice'),
    () => import('../pages/sales/Pending'),
    () => import('../pages/sales/OrderPreview'),
    () => import('../pages/sales/History'),
    () => import('../pages/sales/Receipt'),
    () => import('../pages/sales/Returns'),
    () => import('../pages/sales/Debits'),
    () => import('../pages/purchases/Orders'),
    () => import('../pages/purchases/OrderForm'),
    () => import('../pages/purchases/GoodsReceived'),
    () => import('../pages/purchases/Suppliers'),
    () => import('../pages/purchases/Invoices'),
    () => import('../pages/purchases/Payments'),
    () => import('../pages/purchases/Returns'),
    () => import('../pages/inventory/CurrentStock'),
    () => import('../pages/inventory/StockValue'),
    () => import('../pages/inventory/StockValueHistory'),
    () => import('../pages/inventory/PriceList'),
    () => import('../pages/inventory/StockAdjustment'),
    () => import('../pages/inventory/StockCount'),
    () => import('../pages/inventory/StockTransfer'),
    () => import('../pages/inventory/ImportExport'),
    () => import('../pages/expenses/Expenses'),
    () => import('../pages/payroll/Employees'),
    () => import('../pages/payroll/PayRuns'),
    () => import('../pages/reports/ReportPage'),
    () => import('../pages/reports/DayReport'),
    () => import('../pages/reports/NetProfit'),
    () => import('../pages/users/Roles'),
    () => import('../pages/users/Users'),
    () => import('../pages/users/Permissions'),
    () => import('../pages/stores/Stores'),
    () => import('../pages/settings/Configuration'),
    () => import('../pages/settings/Security'),
    () => import('../pages/settings/Appearance'),
    () => import('../pages/settings/Uploads'),
    () => import('../pages/settings/Notifications'),
    () => import('../pages/settings/Tools'),
    () => import('../pages/settings/Integrations'),
    () => import('../utils/receiptPdf'),
  ];
  for (const load of pages) load().catch(() => {});
}
