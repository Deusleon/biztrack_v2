// FILE PATH: frontend/src/utils/receiptData.js
import { t } from './i18n';
import { readSession } from './sessionStore';

/** The store's uploaded logo. The BizTrack app icon is never used on a receipt. */
export function businessLogo(logo) {
  if (!logo) return '';
  const src = typeof logo === 'string' ? logo : (logo.preview || logo.url || '');
  if (!src) return '';
  if (/icon-192|icon-512|brand-emblem|logo-full|favicon/i.test(src)) return '';
  return src;
}

/** jsPDF can draw a data URL. A remote logo is fetched first. */
const LOGO_CACHE = 'biztrack-receipt-logo';

function savedLogo(src) {
  try {
    const saved = JSON.parse(localStorage.getItem(LOGO_CACHE) || 'null');
    return saved?.src === src && saved.data ? saved.data : '';
  } catch {
    return '';
  }
}

export async function logoDataUrl(logo) {
  const src = businessLogo(logo);
  if (!src) return '';
  if (src.startsWith('data:')) return src;
  try {
    const res = await fetch(src);
    if (!res.ok) return savedLogo(src);
    const blob = await res.blob();
    const data = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    });
    if (data) {
      try { localStorage.setItem(LOGO_CACHE, JSON.stringify({ src, data })); } catch { /* the logo is still used for this receipt */ }
    }
    return data || savedLogo(src);
  } catch {
    return savedLogo(src);
  }
}

export function imageKind(dataUrl) {
  return /^data:image\/jpe?g/i.test(String(dataUrl)) ? 'JPEG' : 'PNG';
}

/**
 * Builds the object utils/receiptPdf.js draws from — the same shape BizTrack always used.
 * `sale` can be either the reply of "sell" ({ invoice_number, items, customerInfo, paymentInfo, … }) or a row loaded from
 * sales history ({ payment, items }); `settings` is the store's settings (business name, currency, VAT, discount…).
 */
export const buildReceiptData = ({ sale = {}, settings = {}, cashierName, storeId }) => {
  const pay = sale.paymentInfo || sale.payment || {};
  const cust = sale.customerInfo || { name: pay.customer_name, phone: pay.customer_phone };
  const rawItems = sale.items || [];
  const items = rawItems.map((i) => ({ id: i.product_id || i.id, name: i.name || i.product_name, quantity: i.quantity, price: i.price, discount: i.discount }));
  const resolvedStoreId = storeId || settings.storeId || readSession('currentStoreId') || '';
  return {
    businessInfo: {
      name: settings.businessName || 'BizTrack',
      address: settings.address || '', phone: settings.phone || '', email: settings.email || '', website: settings.website || '',
      tin: settings.tinNumber || '', VRN: settings.vrnNumber || '',
      logo: businessLogo(settings.logo), footer: settings.receiptFooterText || '',
    },
    orderInfo: { invoice_number: sale.invoice_number || pay.invoice_number, sales_date: pay.sales_date || sale.sales_date, cashierName: pay.cashier_name || sale.cashier_name || sale.cashierName || cashierName || '', items },
    customerInfo: { name: cust?.name || t('walk_in'), phone: cust?.phone || '', tin: cust?.tin || '', address: cust?.address || '', email: cust?.email || '' },
    paymentInfo: {
      method: pay.payment_method || sale.payment_method,
      saleType: pay.sale_type || sale.sale_type || '',
      status: pay.payment_status || (Number(pay.amount_due) > 0 ? 'partial_paid' : 'paid'),
      subTotal: pay.subtotal || '0', taxAmount: pay.total_vat || '0', amountDue: pay.amount_due || '0', amountPaid: pay.amount_paid || '0',
      amountChange: pay.amount_change || '0', amountTotal: pay.total_amount || sale.total_amount || '0', amountDiscount: pay.total_discount || '0',
      dueDate: pay.due_date || sale.due_date || '',
    },
    items,
    storeId: resolvedStoreId,
    settings: { ...settings, storeId: resolvedStoreId },
  };
};

export const RECEIPT_SIZE_OPTIONS = [
  { value: '58mm', label: 'size_58mm' },
  { value: '80mm', label: 'size_80mm' },
  { value: 'A5', label: 'size_a5' },
  { value: 'A4', label: 'size_a4' },
];
