import * as _n from 'express';
const express = _n.default ?? _n;
import verifyToken from '../middlewares/authMiddleware.js';
import { checkStorePermission } from '../middlewares/permissions.js';
import { featureGate } from '../middlewares/featureGate.js';
import * as payroll from '../controllers/payroll.controller.js';

const router = express.Router();
router.use(featureGate('payroll'));

const view = checkStorePermission(['view_payroll', 'manage_payroll']);
const manage = checkStorePermission(['manage_payroll']);

router.get('/employees', verifyToken, view, payroll.listEmployees);
router.post('/employees', verifyToken, manage, payroll.saveEmployee);
router.put('/employees/:id', verifyToken, manage, payroll.saveEmployee);
router.delete('/employees/:id', verifyToken, manage, payroll.removeEmployee);

router.get('/runs', verifyToken, view, payroll.listRuns);
router.post('/runs', verifyToken, manage, payroll.createRun);
router.get('/runs/:id', verifyToken, view, payroll.getRun);
router.post('/runs/:id/rebuild', verifyToken, manage, payroll.rebuildRun);
router.post('/runs/:id/pay', verifyToken, manage, payroll.markRunPaid);
router.delete('/runs/:id', verifyToken, manage, payroll.removeRun);

export default router;
