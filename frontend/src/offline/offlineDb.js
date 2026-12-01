import initSqlJs from 'sql.js/dist/sql-wasm.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import {
  ensureSchema, replaceCatalog, saveProductList, saveCustomerList, listProducts, listCustomers, pendingCount,
  pendingStores, pendingSales, queueSale, removeSales, nextOfflineNumber,
  saveHttp, readHttp, enqueueHttp, queuedHttpCount, queuedHttpStores, queuedHttp, removeHttp, patchHttpLists,
} from './sqliteStore';

let opening;

function idb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('biztrack-offline', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readFile() {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('files', 'readonly');
    const request = tx.objectStore('files').get('sqlite');
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function writeFile(bytes) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite');
    tx.objectStore('files').put(bytes, 'sqlite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function open() {
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  const saved = await readFile();
  const db = saved ? new SQL.Database(saved) : new SQL.Database();
  ensureSchema(db);
  const persist = async () => {
    await writeFile(db.export());
  };
  return { db, persist };
}

function ready() {
  if (!opening) opening = open();
  return opening;
}

// One write at a time, so a sale and a catalog refresh cannot overwrite each other.
let tail = Promise.resolve();
function turn(fn) {
  const job = tail.then(fn, fn);
  tail = job.then(() => {}, () => {});
  return job;
}

export function deviceId() {
  const key = 'biztrack-device-id';
  let id = localStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(key, id);
  }
  return id;
}

async function remember(storeId, write) {
  return turn(async () => {
    const { db, persist } = await ready();
    if (pendingCount(db, storeId) > 0) return;
    write(db);
    await persist();
  });
}

export async function rememberProducts(storeId, products) {
  await remember(storeId, (db) => saveProductList(db, storeId, products));
}

export async function rememberCustomers(storeId, customers) {
  await remember(storeId, (db) => saveCustomerList(db, storeId, customers));
}

export async function rememberCatalog(storeId, products, customers) {
  return turn(async () => {
    const { db, persist } = await ready();
    if (pendingCount(db, storeId) > 0) return;
    replaceCatalog(db, storeId, products, customers);
    await persist();
  });
}

export async function localProducts(storeId) {
  const { db } = await ready();
  return listProducts(db, storeId);
}

export async function localCustomers(storeId) {
  const { db } = await ready();
  return listCustomers(db, storeId);
}

export async function localPending() {
  const { db } = await ready();
  return pendingStores(db);
}

export async function localPendingSales(storeId) {
  const { db } = await ready();
  return pendingSales(db, storeId);
}

/** Saves the sale and deducts stock. Returns the offline receipt number. */
export async function saveOfflineSale({ storeId, storeName, clientSaleId, payload, lines }) {
  return turn(async () => {
    const { db, persist } = await ready();
    const soldAt = new Date().toISOString();
    const offlineNumber = nextOfflineNumber(db, deviceId());
    const stored = { ...payload, clientSaleId, deviceId: deviceId(), soldAt, offlineNumber };
    queueSale(db, { storeId, storeName, clientSaleId, soldAt, payload: stored, lines });
    await persist();
    return { offlineNumber, products: listProducts(db, storeId) };
  });
}

export async function forgetSynced(clientSaleIds) {
  return turn(async () => {
    const { db, persist } = await ready();
    removeSales(db, clientSaleIds);
    await persist();
  });
}

export async function rememberResponse(storeId, entry) {
  return turn(async () => {
    const { db, persist } = await ready();
    saveHttp(db, { storeId, ...entry });
    await persist();
  });
}

export async function cachedResponse(storeId, key, path) {
  const { db } = await ready();
  const body = readHttp(db, storeId, key, path);
  if (!body || !/\/products\/|\/pricelist|\/inventory\/store-stock|\/inventory\/batchwise|\/sync\/catalog/.test(path)) return body;
  const products = listProducts(db, storeId);
  if (!products.length) return body;
  const stock = new Map(products.map((product) => [String(product.id), product.currentStock]));
  const copy = JSON.parse(JSON.stringify(body));
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    const id = node.id || node.product_id || node.productId;
    if (id != null && stock.has(String(id))) {
      const qty = stock.get(String(id));
      if ('current_stock' in node) node.current_stock = qty;
      if ('currentStock' in node) node.currentStock = qty;
      if ('availableStock' in node) node.availableStock = qty;
    }
    Object.values(node).forEach(visit);
  };
  visit(copy);
  return copy;
}

export async function queueRequest(row) {
  return turn(async () => {
    const { db, persist } = await ready();
    enqueueHttp(db, row);
    patchHttpLists(db, row.storeId, { method: row.method, url: row.url, data: row.body });
    await persist();
  });
}

export async function httpWaiting() {
  const { db } = await ready();
  return queuedHttpStores(db);
}

export async function httpWaitingCount(storeId) {
  const { db } = await ready();
  return queuedHttpCount(db, storeId);
}

export async function httpWaitingFor(storeId) {
  const { db } = await ready();
  return queuedHttp(db, storeId);
}

export async function forgetRequest(id) {
  return turn(async () => {
    const { db, persist } = await ready();
    removeHttp(db, id);
    await persist();
  });
}

/** A failed request never reached a readable answer, so the sale can stay on this computer. */
export function networkDown(err) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const code = err?.original?.code;
  return err?.status == null && (code === 'ERR_NETWORK' || code === 'ECONNREFUSED');
}
