import pool from '../config/db.js';
import { syncActiveCart, recordSale } from '../controllers/sales.controller.js';

function invoke(handler, req) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) {
        if (settled) return;
        settled = true;
        if (this.statusCode >= 400 || body?.success === false) {
          const error = new Error(body?.message || body?.error || 'Request failed');
          error.status = this.statusCode;
          error.body = body;
          reject(error);
        } else resolve(body);
      },
    };
    Promise.resolve(handler(req, res)).catch((error) => {
      if (!settled) { settled = true; reject(error); }
    });
  });
}

async function stockOnHand(storeId, productId) {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(CASE WHEN type = 'IN' THEN quantity WHEN type = 'OUT' THEN -quantity ELSE 0 END), 0) AS qty
     FROM inventory_movements WHERE store_id = $1 AND product_id = $2`,
    [storeId, productId],
  );
  return Number(rows[0].qty) || 0;
}

/** Adds the missing units so a sale the customer already took can be recorded, and returns how to undo it. */
async function coverShortfall(storeId, userId, productId, quantity, clientSaleId) {
  const have = await stockOnHand(storeId, productId);
  const short = Math.round((Number(quantity) - have) * 1000) / 1000;
  if (short <= 0) return null;
  const batch = await pool.query(
    `INSERT INTO inventory_batches (store_id, product_id, batch_number, cost_price, status, created_by, selling_price)
     VALUES ($1, $2, 'OFFLINE-CORRECTION', 0, 'in_use', $3, 0)
     ON CONFLICT (store_id, product_id, batch_number) DO UPDATE SET status = 'in_use'
     RETURNING id`,
    [storeId, productId, userId],
  );
  const movement = await pool.query(
    `INSERT INTO inventory_movements (store_id, product_id, batch_id, quantity, type, note, created_by, transaction_date)
     VALUES ($1, $2, $3, $4, 'IN', $5, $6, NOW())
     RETURNING id`,
    [storeId, productId, batch.rows[0].id, short, `Offline stock correction ${clientSaleId}`, userId],
  );
  const name = await pool.query('SELECT name FROM products WHERE id = $1', [productId]);
  return { productId, name: name.rows[0]?.name || '', quantity: short, movementId: movement.rows[0].id };
}

async function undoCovers(covers) {
  const ids = (covers || []).map((cover) => cover.movementId).filter(Boolean);
  if (!ids.length) return;
  await pool.query('DELETE FROM inventory_movements WHERE id = ANY($1::uuid[])', [ids]);
}

function cartItemsOf(sale) {
  return (sale.items || []).map((item) => ({
    product_id: item.product_id,
    quantity: Number(item.quantity) || 0,
    price: Number(item.selling_price ?? item.price) || 0,
    discount: Number(item.discount) || 0,
    discount_mode: item.discount_mode || 'amount',
    customer_id: sale.customerId || null,
  })).filter((item) => item.product_id && item.quantity > 0);
}

/**
 * Sends one computer's saved sales into the live shop, oldest first.
 * A sale that was already received is skipped. If more was sold than the stock
 * on record, the difference is added and listed as a correction, then the sale
 * deducts it through the normal sale path.
 */
export async function applyOfflineSales({ user, deviceId, sales }) {
  const storeId = user.current_store_id;
  const ordered = [...(sales || [])].sort((a, b) => String(a.soldAt || '').localeCompare(String(b.soldAt || '')));
  const results = [];
  for (const sale of ordered) {
    const clientSaleId = String(sale.clientSaleId || '');
    if (!clientSaleId) {
      return { results, error: 'Each offline sale needs an id.', clientSaleId: null };
    }
    const body = {
      ...sale,
      storeId,
      deviceId: deviceId || sale.deviceId || '',
      clientSaleId,
      cart_code: `OFFLINE-${clientSaleId}`,
    };
    const req = { user, body, headers: {}, ip: null };
    let covers = [];
    try {
      await invoke(syncActiveCart, { ...req, body: { cart_code: body.cart_code, items: cartItemsOf(sale), sales_date: sale.salesDate, amount_paid: sale.amountPaid, notes: sale.paymentNotes } });
      let recorded;
      try {
        recorded = await invoke(recordSale, req);
      } catch (error) {
        if (error.body?.code !== 'insufficient_stock') throw error;
        const totals = new Map();
        for (const item of sale.items || []) totals.set(item.product_id, (totals.get(item.product_id) || 0) + (Number(item.quantity) || 0));
        for (const [productId, quantity] of totals) {
          const cover = await coverShortfall(storeId, user.id, productId, quantity, clientSaleId);
          if (cover) covers.push(cover);
        }
        recorded = await invoke(recordSale, req);
      }
      if (covers.length) {
        await pool.query(
          `UPDATE offline_sales SET correction = $1::jsonb WHERE store_id = $2 AND client_sale_id = $3`,
          [JSON.stringify(covers.map(({ productId, name, quantity }) => ({ productId, name, quantity }))), storeId, clientSaleId],
        );
        for (const cover of covers) {
          await pool.query(
            `INSERT INTO offline_stock_corrections (store_id, product_id, client_sale_id, device_id, quantity, note)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [storeId, cover.productId, clientSaleId, deviceId || '', cover.quantity, cover.name],
          );
        }
      }
      results.push({
        clientSaleId,
        invoiceNumber: recorded.invoice_number,
        alreadySynced: !!recorded.alreadySynced,
        corrections: covers.map(({ productId, name, quantity }) => ({ productId, name, quantity })),
      });
    } catch (error) {
      await undoCovers(covers);
      return { results, error: error.message || 'Could not send a saved sale.', clientSaleId };
    }
  }
  return { results, error: null };
}

/** Products, stock and customers in one reply, so a computer can refresh quickly before the next offline period. */
export async function catalogForStore(storeId, priceCategoryId) {
  const category = /^[0-9a-f-]{36}$/i.test(String(priceCategoryId || '')) ? priceCategoryId : null;
  const products = await pool.query(
    `SELECT p.id, p.name, p.barcode, p.unit, p.status,
            COALESCE((
              SELECT SUM(CASE WHEN im.type = 'IN' THEN im.quantity WHEN im.type = 'OUT' THEN -im.quantity ELSE 0 END)
              FROM inventory_movements im
              WHERE im.product_id = p.id AND im.store_id = p.store_id
            ), 0) AS stock,
            COALESCE((
              SELECT sp.price FROM selling_prices sp
              JOIN inventory_batches ib ON ib.id = sp.batch_id
              WHERE ib.product_id = p.id AND ib.store_id = p.store_id
                AND ($2::uuid IS NULL OR sp.price_category_id = $2)
              ORDER BY CASE WHEN ib.status = 'in_use' THEN 0 ELSE 1 END, ib.created_at DESC
              LIMIT 1
            ), p.price) AS price
     FROM products p
     WHERE p.store_id = $1 AND p.status IS DISTINCT FROM 'inactive'
     ORDER BY p.name ASC`,
    [storeId, category],
  );
  const customers = await pool.query(
    `SELECT id, name, phone, email, address, credit_limit, current_balance, credit_due_days
     FROM customers WHERE store_id = $1 ORDER BY name ASC LIMIT 5000`,
    [storeId],
  );
  return {
    products: products.rows.map((row) => ({
      id: row.id,
      name: row.name,
      barcode: row.barcode,
      unit: row.unit,
      status: row.status,
      price: Number(row.price) || 0,
      currentStock: Number(row.stock) || 0,
    })),
    customers: customers.rows,
  };
}
