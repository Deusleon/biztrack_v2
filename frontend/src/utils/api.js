// FILE PATH: frontend/src/utils/api.js
import axios from 'axios';
import { t, toastLanguage } from './i18n';
import { readSession, clearAuthSession, setLoginNotice } from './sessionStore';
import { cachedResponse, rememberResponse, queueRequest } from '../offline/offlineDb';

// BizTrack's API lives under /api (not /api/v1).
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api';

export const createApi = (unwrap = true) => {
const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true, // the refresh-token cookie
  // Without a limit a stalled request (slow mobile network, server waking up) leaves the page on "Loading…" forever.
  timeout: 30000,
  headers: { 'Content-Type': 'application/json' },
});

// Endpoints that work without being signed in — they must never trigger the "session expired" redirect.
const PUBLIC_ENDPOINTS = [
  '/auth/login', '/auth/register', '/auth/verify-email', '/auth/resend-email',
  '/auth/forgot-password', '/auth/reset-password', '/support/tickets/public', '/support/tickets/track',
  '/public/receipts', '/sales/receipts/verify',
];
const isPublic = (url = '') => PUBLIC_ENDPOINTS.some((e) => url.includes(e));

const currentLang = () => toastLanguage();

// Sales keep their own outbox (stock and receipt numbers). Everything else can be saved and sent later.
const LEAVE_TO_PAGE = ['/sales/sell-cart', '/sales/sync-cart', '/sales/cart-by-barcode', '/sync/', '/qz/', '/auth/'];

const storeOf = (config) => {
  const headers = config?.headers;
  const fromHeader = headers && typeof headers.get === 'function' ? headers.get('X-Store-ID') : headers?.['X-Store-ID'];
  return fromHeader || readSession('currentStoreId') || 'account';
};
const pathOf = (config) => String(config?.url || '').split('?')[0];
const paramsKey = (params) => {
  if (!params || typeof params !== 'object') return '';
  return Object.keys(params).filter((key) => params[key] !== undefined).sort().map((key) => `${key}=${params[key] ?? ''}`).join('&');
};
const responseKey = (config) => `${String(config?.method || 'get').toLowerCase()} ${pathOf(config)}?${paramsKey(config.params)}`;
const lostNetwork = (error) => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (error?.response) return false;
  return error?.code === 'ERR_NETWORK' || error?.code === 'ECONNREFUSED';
};
const isReplay = (config) => {
  const headers = config?.headers;
  const value = headers && typeof headers.get === 'function' ? headers.get('X-Offline-Replay') : headers?.['X-Offline-Replay'];
  return value === '1' || value === 1;
};
const plainBody = (data) => {
  if (typeof FormData !== 'undefined' && data instanceof FormData) return undefined;
  if (typeof data === 'string') {
    try { return JSON.parse(data); } catch { return undefined; }
  }
  if (data == null) return null;
  try { return JSON.parse(JSON.stringify(data)); } catch { return undefined; }
};
const ONE_FIELD = [
  [/\/customers(\/|$)/, 'customer'],
  [/\/price-categories/, 'priceCategory'],
  [/\/categories\//, 'category'],
  [/\/products\//, 'product'],
  [/\/suppliers\//, 'supplier'],
  [/\/payroll\/employees/, 'employee'],
  [/\/payroll\/runs/, 'run'],
  [/\/roles(\/|$)/, 'role'],
  [/\/store-users\//, 'user'],
];
const offlineBody = (config, data) => {
  const row = { ...(data && typeof data === 'object' && !Array.isArray(data) ? data : {}), id: data?.id || `local-${Date.now()}` };
  const body = { success: true, offline: true, message: t('offline_saved_change'), data: row };
  const hit = ONE_FIELD.find(([re]) => re.test(pathOf(config)));
  if (hit) body[hit[1]] = row;
  return body;
};

// Request: token, current store (every store-scoped route reads X-Store-ID) and language.
api.interceptors.request.use((config) => {
  const token = readSession('accessToken');
  if (token && !isPublic(config.url)) config.headers.Authorization = `Bearer ${token}`;
  const storeId = readSession('currentStoreId');
  if (storeId && !isPublic(config.url)) config.headers['X-Store-ID'] = storeId;
  config.headers['x-language'] = currentLang();
  return config;
}, (error) => Promise.reject(error));

/**
 * Turns any axios failure into an object with a readable `.message`.
 *
 *   1. JSON error body      → { message: '...' }   (BizTrack's servers answer like this)
 *   2. no response at all   → network failure, timeout, server restarting
 *   3. non-JSON body        → an HTML 502 page from a proxy
 *
 * The original object is kept on `.original`; the HTTP status on `.status`, any `code` the server sent on `.code`.
 */
const normalizeApiError = (error) => {
  const data = error.response?.data;
  if (data && typeof data === 'object') {
    return { ...data, success: false, status: error.response.status, message: data.message || data.error || `Request failed (HTTP ${error.response.status}).`, original: error, response: error.response };
  }
  if (data && typeof data !== 'object') {
    return { success: false, status: error.response.status, message: `Server error (HTTP ${error.response.status}). The response wasn't valid JSON.`, original: error };
  }
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const timedOut = error.code === 'ECONNABORTED';
  return {
    success: false, status: null, original: error,
    message: offline ? t('check_internet_connection')
      : timedOut ? 'The server took too long to respond. Try again in a moment.'
      : "Couldn't reach the server. It may be restarting — try again in a moment.",
  };
};

api.interceptors.response.use(
  async (response) => {
    const body = unwrap ? response.data : response;
    const config = response.config || {};
    if (unwrap && String(config.method || 'get').toLowerCase() === 'get' && body && typeof body === 'object' && (!config.responseType || config.responseType === 'json') && !pathOf(config).includes('/sync/ping')) {
      try { await rememberResponse(storeOf(config), { key: responseKey(config), path: pathOf(config), body }); }
      catch { /* the screen still shows the live answer if the copy cannot be written */ }
    }
    return body;
  },
  async (error) => {
    const status = error.response?.status;
    const code = error.response?.data?.code;
    const url = error.config?.url || '';

    // 401 on a signed-in page: the session is over. (Not on login itself — that page shows its own message.)
    if (status === 401 && !isPublic(url) && readSession('accessToken')) {
      clearAuthSession();
      setLoginNotice(code === 'SESSION_REPLACED' ? 'signed_in_elsewhere' : 'unauthorized');
      if (!window.location.pathname.startsWith('/login')) window.location.replace('/login');
    }

    // 428 = the password has expired and must be changed first.
    if (status === 428 && !isPublic(url)) {
      window.dispatchEvent(new CustomEvent('biztrack:password-change-required', { detail: error.response.data }));
      const redirect = error.response.data?.redirect || '/profile?passwordExpired=1';
      if (!window.location.pathname.startsWith('/profile')) window.location.href = redirect;
    }

    // 402 = the subscription has lapsed. The app locks itself (SubscriptionContext) and shows the Subscription page.
    if (status === 402 && !isPublic(url)) {
      window.dispatchEvent(new CustomEvent('biztrack:subscription-locked', { detail: { code } }));
    }

    const config = error.config || {};
    if (!error.response && lostNetwork(error) && !isReplay(config)) {
      const method = String(config.method || 'get').toLowerCase();
      if (method === 'get') {
        const saved = await cachedResponse(storeOf(config), responseKey(config), pathOf(config)).catch(() => null);
        if (saved) return saved;
      } else if (!LEAVE_TO_PAGE.some((part) => url.includes(part)) && config.responseType !== 'blob') {
        const data = plainBody(config.data);
        if (data !== undefined) {
          await queueRequest({
            id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `local-${Date.now()}`,
            storeId: storeOf(config),
            createdAt: new Date().toISOString(),
            method,
            url: pathOf(config),
            params: config.params || null,
            body: data,
          });
          return offlineBody(config, data);
        }
      }
    }

    return Promise.reject(normalizeApiError(error));
  },
);

return api;
};

/** The app's own client: resolves to the response BODY. */
const api = createApi(true);
export default api;
