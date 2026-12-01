import * as _n from 'express';
const express = _n.default ?? _n;
import verifyToken from '../middlewares/authMiddleware.js';
import { checkStorePermission } from '../middlewares/permissions.js';
import * as sync from '../controllers/sync.controller.js';

const router = express.Router();
const sell = checkStorePermission(['create_invoice']);

router.get('/ping', verifyToken, sync.ping);
router.post('/offline-sales', verifyToken, sell, sync.pushSales);
router.get('/catalog', verifyToken, sell, sync.pullCatalog);

export default router;
