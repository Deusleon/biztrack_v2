/**
 * The offline shop book. It is a real SQLite database, one per computer.
 * Each store on that computer has its own products, customers and unsent sales.
 * Nothing here talks to the network.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS products (
  store_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT,
  barcode TEXT,
  stock REAL NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  PRIMARY KEY (store_id, id)
);
CREATE TABLE IF NOT EXISTS customers (
  store_id TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (store_id, id)
);
CREATE TABLE IF NOT EXISTS outbox (
  client_sale_id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  store_name TEXT,
  sold_at TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS outbox_store_idx ON outbox (store_id, sold_at);
CREATE TABLE IF NOT EXISTS http_cache (
  store_id TEXT NOT NULL,
  cache_key TEXT NOT NULL,
  path TEXT NOT NULL,
  body TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  PRIMARY KEY (store_id, cache_key)
);
CREATE INDEX IF NOT EXISTS http_cache_path_idx ON http_cache (store_id, path, saved_at);
CREATE TABLE IF NOT EXISTS http_queue (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  method TEXT NOT NULL,
  url TEXT NOT NULL,
  params TEXT,
  body TEXT
);
`;

export function ensureSchema(db) {
  db.run(SCHEMA);
}

function all(db, sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

export function saveProductList(db, storeId, products) {
  db.run('BEGIN');
  try {
    db.run('DELETE FROM products WHERE store_id = ?', [storeId]);
    for (const product of products || []) {
      const stock = Number(product.currentStock) || 0;
      db.run(
        'INSERT INTO products (store_id, id, name, barcode, stock, data) VALUES (?, ?, ?, ?, ?, ?)',
        [storeId, String(product.id), product.name || '', product.barcode || '', stock, JSON.stringify({ ...product, currentStock: stock })],
      );
    }
    db.run('COMMIT');
  } catch (error) {
    db.run('ROLLBACK');
    throw error;
  }
}

export function saveCustomerList(db, storeId, customers) {
  db.run('BEGIN');
  try {
    db.run('DELETE FROM customers WHERE store_id = ?', [storeId]);
    for (const customer of customers || []) {
      if (!customer?.id) continue;
      db.run('INSERT INTO customers (store_id, id, data) VALUES (?, ?, ?)', [storeId, String(customer.id), JSON.stringify(customer)]);
    }
    db.run('COMMIT');
  } catch (error) {
    db.run('ROLLBACK');
    throw error;
  }
}

export function replaceCatalog(db, storeId, products, customers) {
  db.run('BEGIN');
  try {
    db.run('DELETE FROM products WHERE store_id = ?', [storeId]);
    db.run('DELETE FROM customers WHERE store_id = ?', [storeId]);
    for (const product of products || []) {
      const stock = Number(product.currentStock) || 0;
      db.run(
        'INSERT INTO products (store_id, id, name, barcode, stock, data) VALUES (?, ?, ?, ?, ?, ?)',
        [storeId, String(product.id), product.name || '', product.barcode || '', stock, JSON.stringify({ ...product, currentStock: stock })],
      );
    }
    for (const customer of customers || []) {
      if (!customer?.id) continue;
      db.run('INSERT INTO customers (store_id, id, data) VALUES (?, ?, ?)', [storeId, String(customer.id), JSON.stringify(customer)]);
    }
    db.run('COMMIT');
  } catch (error) {
    db.run('ROLLBACK');
    throw error;
  }
}

export function listProducts(db, storeId) {
  return all(db, 'SELECT data, stock FROM products WHERE store_id = ? ORDER BY name', [storeId]).map((row) => {
    const product = JSON.parse(row.data);
    product.currentStock = Number(row.stock) || 0;
    return product;
  });
}

export function listCustomers(db, storeId) {
  return all(db, 'SELECT data FROM customers WHERE store_id = ?', [storeId]).map((row) => JSON.parse(row.data));
}

export function pendingCount(db, storeId) {
  return all(db, 'SELECT COUNT(*) AS n FROM outbox WHERE store_id = ?', [storeId])[0]?.n || 0;
}

/** Sales still waiting on this computer, oldest first, grouped by shop. */
export function pendingStores(db) {
  return all(db, `SELECT store_id AS storeId, store_name AS storeName, COUNT(*) AS count
    FROM outbox GROUP BY store_id, store_name ORDER BY MIN(sold_at)`);
}

export function pendingSales(db, storeId) {
  return all(db, 'SELECT payload FROM outbox WHERE store_id = ? ORDER BY sold_at ASC, client_sale_id ASC', [storeId])
    .map((row) => JSON.parse(row.payload));
}

/** 1.4 stays 1.4. Three decimal places is enough for a quantity and drops float dust. */
export function exactQty(value) {
  const n = Number(String(value ?? '').replace(/,/g, ''));
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1000) / 1000;
}

/**
 * Saves one completed sale and deducts its quantities from this computer's stock.
 * The same sale id is never stored twice. The deduction is done in JavaScript
 * so a quantity such as 1.4 is taken off in full.
 */
export function queueSale(db, { storeId, storeName, clientSaleId, soldAt, payload, lines }) {
  const existing = all(db, 'SELECT client_sale_id FROM outbox WHERE client_sale_id = ?', [clientSaleId]);
  if (existing.length) return pendingSales(db, storeId).find((sale) => sale.clientSaleId === clientSaleId);
  db.run('BEGIN');
  try {
    for (const line of lines || []) {
      const qty = exactQty(line.quantity);
      if (!line.product_id || qty <= 0) continue;
      const rows = all(db, 'SELECT stock, data FROM products WHERE store_id = ? AND id = ?', [storeId, String(line.product_id)]);
      if (!rows.length) continue;
      const next = exactQty(Number(rows[0].stock) - qty);
      let data = rows[0].data;
      try {
        const product = JSON.parse(data);
        product.currentStock = next;
        data = JSON.stringify(product);
      } catch { /* the stock column is still updated */ }
      db.run('UPDATE products SET stock = ?, data = ? WHERE store_id = ? AND id = ?', [next, data, storeId, String(line.product_id)]);
    }
    db.run(
      'INSERT INTO outbox (client_sale_id, store_id, store_name, sold_at, payload) VALUES (?, ?, ?, ?, ?)',
      [clientSaleId, storeId, storeName || '', soldAt, JSON.stringify(payload)],
    );
    db.run('COMMIT');
  } catch (error) {
    db.run('ROLLBACK');
    throw error;
  }
  return payload;
}

export function removeSales(db, clientSaleIds) {
  for (const id of clientSaleIds || []) db.run('DELETE FROM outbox WHERE client_sale_id = ?', [id]);
}

/** The next offline receipt number for this computer. */
export function nextOfflineNumber(db, deviceId) {
  db.run('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
  const row = all(db, "SELECT value FROM meta WHERE key = 'offline_seq'")[0];
  const seq = (Number(row?.value) || 0) + 1;
  db.run("INSERT INTO meta (key, value) VALUES ('offline_seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [String(seq)]);
  const tail = String(deviceId || 'XXXX').replace(/-/g, '').slice(-4).toUpperCase();
  return `OFF-${tail}-${String(seq).padStart(4, '0')}`;
}

export function saveHttp(db, { storeId, key, path, body }) {
  db.run(
    'INSERT INTO http_cache (store_id, cache_key, path, body, saved_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(store_id, cache_key) DO UPDATE SET path = excluded.path, body = excluded.body, saved_at = excluded.saved_at',
    [storeId, key, path, JSON.stringify(body), new Date().toISOString()],
  );
  const extra = all(db, 'SELECT cache_key FROM http_cache WHERE store_id = ? ORDER BY saved_at DESC', [storeId]);
  for (const row of extra.slice(400)) db.run('DELETE FROM http_cache WHERE store_id = ? AND cache_key = ?', [storeId, row.cache_key]);
}

export function readHttp(db, storeId, key, path) {
  const exact = all(db, 'SELECT body FROM http_cache WHERE store_id = ? AND cache_key = ?', [storeId, key])[0];
  if (exact) return JSON.parse(exact.body);
  const closest = all(db, 'SELECT body FROM http_cache WHERE store_id = ? AND path = ? ORDER BY saved_at DESC LIMIT 1', [storeId, path])[0];
  return closest ? JSON.parse(closest.body) : null;
}

export function enqueueHttp(db, row) {
  db.run(
    'INSERT INTO http_queue (id, store_id, created_at, method, url, params, body) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [row.id, row.storeId, row.createdAt, row.method, row.url, JSON.stringify(row.params || null), JSON.stringify(row.body ?? null)],
  );
}

export function queuedHttpCount(db, storeId) {
  const sql = storeId
    ? 'SELECT COUNT(*) AS n FROM http_queue WHERE store_id = ?'
    : 'SELECT COUNT(*) AS n FROM http_queue';
  return all(db, sql, storeId ? [storeId] : [])[0]?.n || 0;
}

export function queuedHttpStores(db) {
  return all(db, 'SELECT store_id AS storeId, COUNT(*) AS count FROM http_queue GROUP BY store_id ORDER BY MIN(created_at)');
}

export function queuedHttp(db, storeId) {
  return all(db, 'SELECT id, store_id AS storeId, method, url, params, body FROM http_queue WHERE store_id = ? ORDER BY created_at ASC, id ASC', [storeId])
    .map((row) => ({ ...row, params: JSON.parse(row.params || 'null'), body: JSON.parse(row.body || 'null') }));
}

export function removeHttp(db, id) {
  db.run('DELETE FROM http_queue WHERE id = ?', [id]);
}

const ROW_ID = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The list address, without the row id, so a save updates the list it belongs to. */
function collectionPath(url) {
  const path = String(url || '').split('?')[0];
  if (/\/store-users\/[^/]+\/users$/.test(path) || /^\/store-users\/[^/]+$/.test(path)) return '/store-users';
  return path.replace(ROW_ID, '').replace(/\/\d+$/, '');
}

function sameList(cachePath, requestUrl) {
  const cache = String(cachePath || '').split('?')[0];
  const request = collectionPath(requestUrl);
  return collectionPath(cache) === request || cache.replace(ROW_ID, '') === request;
}

const LIST_FIELDS = [
  [/\/customers(\/|$)/, 'customers'],
  [/\/price-categories/, 'priceCategories'],
  [/\/categories\//, 'categories'],
  [/\/products\//, 'products'],
  [/\/suppliers\//, 'suppliers'],
  [/\/store-users\//, 'users'],
  [/\/expenses(\/|$)/, 'data'],
  [/\/payroll\/employees/, 'employees'],
  [/\/payroll\/runs/, 'runs'],
  [/\/roles(\/|$)/, 'roles'],
  [/\/purchases\//, 'data'],
];

function listField(url) {
  const path = String(url || '').split('?')[0];
  return LIST_FIELDS.find(([re]) => re.test(path))?.[1] || null;
}

/**
 * A create, edit or delete made offline is written into the saved lists,
 * so the screen shows it before the internet comes back.
 */
export function patchHttpLists(db, storeId, { method, url, data }) {
  const field = listField(url);
  if (!field) return;
  const verb = String(method || '').toUpperCase();
  const rows = all(db, 'SELECT cache_key, path, body FROM http_cache WHERE store_id = ?', [storeId]);
  for (const row of rows) {
    if (!sameList(row.path, url) || listField(row.path) !== field) continue;
    let body;
    try { body = JSON.parse(row.body); } catch { continue; }
    const list = body?.[field];
    if (!Array.isArray(list)) continue;
    const idFromUrl = String(url).split('?')[0].split('/').pop();
    if (verb === 'DELETE') {
      body[field] = list.filter((item) => String(item?.id) !== idFromUrl);
      if (body.pagination && body.pagination.total > 0) body.pagination.total -= 1;
    } else if (verb === 'PUT' || verb === 'PATCH') {
      const idx = list.findIndex((item) => String(item?.id) === idFromUrl);
      if (idx >= 0) list[idx] = { ...list[idx], ...(data || {}) };
    } else if (verb === 'POST') {
      const rowId = data?.id || `local-${Date.now()}`;
      list.unshift({ ...(data || {}), id: rowId });
      if (body.pagination && body.pagination.total != null) body.pagination.total += 1;
    } else continue;
    db.run('UPDATE http_cache SET body = ?, saved_at = ? WHERE store_id = ? AND cache_key = ?', [JSON.stringify(body), new Date().toISOString(), storeId, row.cache_key]);
  }
}
