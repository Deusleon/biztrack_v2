import { applyOfflineSales, catalogForStore } from '../services/offlineSync.service.js';
import { respondWithError } from '../utils/response.js';

export const ping = (req, res) => res.json({ ok: true });

export const pushSales = async (req, res) => {
  try {
    const sales = Array.isArray(req.body?.sales) ? req.body.sales : [];
    const result = await applyOfflineSales({ user: req.user, deviceId: req.body?.deviceId, sales });
    return res.status(result.error ? 409 : 200).json(result);
  } catch (error) {
    console.error('Offline sync error:', error.message);
    return respondWithError(req, res, 500, 'server_error');
  }
};

export const pullCatalog = async (req, res) => {
  try {
    const storeId = req.user.current_store_id;
    const catalog = await catalogForStore(storeId, req.query.priceCategoryId || null);
    return res.json(catalog);
  } catch (error) {
    console.error('Offline catalog error:', error.message);
    return respondWithError(req, res, 500, 'server_error');
  }
};
