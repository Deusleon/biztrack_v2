import pool from '../config/db.js';
import { t } from '../utils/translate.js';
import { respondWithError } from '../utils/response.js';
import { logActivity } from '../utils/activityLog.js';
import { payrollAmounts } from '../services/payrollCalc.js';

const langOf = (req) => req.headers['x-language'] || req.user?.preferred_language || 'en';
const storeOf = (req) => req.user?.current_store_id || req.user?.current_store_role?.store_id;

function money(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export const listEmployees = async (req, res) => {
  const lang = langOf(req);
  const storeId = storeOf(req);
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 25));
  const offset = (page - 1) * limit;
  const search = String(req.query.search || '').trim();
  try {
    const params = [storeId];
    let where = 'WHERE store_id = $1';
    if (search) {
      params.push(`%${search}%`);
      where += ` AND (full_name ILIKE $${params.length} OR COALESCE(phone, '') ILIKE $${params.length} OR COALESCE(job_title, '') ILIKE $${params.length})`;
    }
    const total = await pool.query(`SELECT COUNT(*)::int AS n FROM employees ${where}`, params);
    const rows = await pool.query(
      `SELECT id, full_name, phone, job_title, basic_salary, nssf_member, tin, status, hired_on, created_at
       FROM employees ${where}
       ORDER BY status DESC, full_name ASC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    return res.json({
      employees: rows.rows,
      pagination: { page, limit, total: total.rows[0].n, totalPages: Math.max(1, Math.ceil(total.rows[0].n / limit)) },
    });
  } catch (error) {
    console.error('List employees error:', error.message);
    return respondWithError(req, res, 500, 'server_error');
  }
};

export const saveEmployee = async (req, res) => {
  const lang = langOf(req);
  const storeId = storeOf(req);
  const id = req.params.id || null;
  const fullName = String(req.body?.full_name || '').trim();
  const salary = money(req.body?.basic_salary);
  if (!fullName) return res.status(400).json({ message: t('employee_name_required', lang) });
  if (salary == null) return res.status(400).json({ message: t('salary_required', lang) });
  const phone = String(req.body?.phone || '').trim() || null;
  const jobTitle = String(req.body?.job_title || '').trim() || null;
  const tin = String(req.body?.tin || '').trim() || null;
  const nssfMember = req.body?.nssf_member !== false && req.body?.nssf_member !== 'false';
  const status = req.body?.status !== false && req.body?.status !== 'false';
  const hiredOn = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.hired_on || '')) ? req.body.hired_on : null;
  try {
    const saved = id
      ? await pool.query(
        `UPDATE employees
         SET full_name = $1, phone = $2, job_title = $3, basic_salary = $4, nssf_member = $5,
             tin = $6, status = $7, hired_on = $8, updated_at = NOW()
         WHERE id = $9 AND store_id = $10
         RETURNING *`,
        [fullName, phone, jobTitle, salary, nssfMember, tin, status, hiredOn, id, storeId],
      )
      : await pool.query(
        `INSERT INTO employees (store_id, full_name, phone, job_title, basic_salary, nssf_member, tin, status, hired_on)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [storeId, fullName, phone, jobTitle, salary, nssfMember, tin, status, hiredOn],
      );
    if (!saved.rows[0]) return res.status(404).json({ message: t('employee_not_found', lang) });
    await logActivity(pool, {
      userId: req.user.id,
      storeId,
      action: id ? 'payroll_employee_updated' : 'payroll_employee_created',
      description: { employee_id: saved.rows[0].id, full_name: fullName, basic_salary: salary },
    });
    return res.status(id ? 200 : 201).json({
      message: t(id ? 'employee_updated' : 'employee_created', lang),
      employee: saved.rows[0],
    });
  } catch (error) {
    console.error('Save employee error:', error.message);
    return respondWithError(req, res, 500, 'server_error');
  }
};

export const removeEmployee = async (req, res) => {
  const lang = langOf(req);
  const storeId = storeOf(req);
  try {
    const used = await pool.query(
      `SELECT 1 FROM payroll_items pi
       JOIN payroll_runs pr ON pr.id = pi.run_id
       WHERE pi.employee_id = $1 AND pr.store_id = $2
       LIMIT 1`,
      [req.params.id, storeId],
    );
    if (used.rows.length) {
      const off = await pool.query(
        `UPDATE employees SET status = false, updated_at = NOW() WHERE id = $1 AND store_id = $2 RETURNING id, full_name`,
        [req.params.id, storeId],
      );
      if (!off.rows[0]) return res.status(404).json({ message: t('employee_not_found', lang) });
      return res.json({ message: t('employee_deactivated', lang), employee: off.rows[0] });
    }
    const removed = await pool.query(
      'DELETE FROM employees WHERE id = $1 AND store_id = $2 RETURNING id, full_name',
      [req.params.id, storeId],
    );
    if (!removed.rows[0]) return res.status(404).json({ message: t('employee_not_found', lang) });
    return res.json({ message: t('employee_deleted', lang) });
  } catch (error) {
    console.error('Remove employee error:', error.message);
    return respondWithError(req, res, 500, 'server_error');
  }
};

async function loadRun(storeId, id) {
  const run = await pool.query(
    `SELECT id, period_year, period_month, status, notes, paid_at, created_at
     FROM payroll_runs WHERE id = $1 AND store_id = $2`,
    [id, storeId],
  );
  if (!run.rows[0]) return null;
  const items = await pool.query(
    `SELECT id, employee_id, full_name, job_title, basic_salary, nssf, employer_nssf, paye, net_pay
     FROM payroll_items WHERE run_id = $1 ORDER BY full_name ASC`,
    [id],
  );
  return { ...run.rows[0], items: items.rows };
}

async function fillRun(client, runId, storeId) {
  await client.query('DELETE FROM payroll_items WHERE run_id = $1', [runId]);
  const people = await client.query(
    `SELECT id, full_name, job_title, basic_salary, nssf_member
     FROM employees WHERE store_id = $1 AND status = true ORDER BY full_name ASC`,
    [storeId],
  );
  for (const person of people.rows) {
    const amounts = payrollAmounts(person.basic_salary, { nssfMember: person.nssf_member !== false });
    await client.query(
      `INSERT INTO payroll_items
        (run_id, employee_id, full_name, job_title, basic_salary, nssf, employer_nssf, paye, net_pay)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [runId, person.id, person.full_name, person.job_title, amounts.basic, amounts.nssf, amounts.employerNssf, amounts.paye, amounts.net],
    );
  }
  return people.rows.length;
}

export const listRuns = async (req, res) => {
  const lang = langOf(req);
  const storeId = storeOf(req);
  try {
    const { rows } = await pool.query(
      `SELECT pr.id, pr.period_year, pr.period_month, pr.status, pr.paid_at, pr.created_at,
              COUNT(pi.id)::int AS employees,
              COALESCE(SUM(pi.net_pay), 0) AS net_pay,
              COALESCE(SUM(pi.basic_salary), 0) AS basic_salary
       FROM payroll_runs pr
       LEFT JOIN payroll_items pi ON pi.run_id = pr.id
       WHERE pr.store_id = $1
       GROUP BY pr.id
       ORDER BY pr.period_year DESC, pr.period_month DESC`,
      [storeId],
    );
    return res.json({ runs: rows });
  } catch (error) {
    console.error('List pay runs error:', error.message);
    return respondWithError(req, res, 500, 'server_error');
  }
};

export const getRun = async (req, res) => {
  const lang = langOf(req);
  try {
    const run = await loadRun(storeOf(req), req.params.id);
    if (!run) return res.status(404).json({ message: t('pay_run_not_found', lang) });
    return res.json({ run });
  } catch (error) {
    console.error('Get pay run error:', error.message);
    return respondWithError(req, res, 500, 'server_error');
  }
};

export const createRun = async (req, res) => {
  const lang = langOf(req);
  const storeId = storeOf(req);
  const year = parseInt(req.body?.year, 10);
  const month = parseInt(req.body?.month, 10);
  if (!year || year < 2000 || year > 2100 || !month || month < 1 || month > 12) {
    return res.status(400).json({ message: t('pay_period_required', lang) });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const active = await client.query(
      'SELECT COUNT(*)::int AS n FROM employees WHERE store_id = $1 AND status = true',
      [storeId],
    );
    if (!active.rows[0].n) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: t('payroll_needs_employee', lang) });
    }
    const created = await client.query(
      `INSERT INTO payroll_runs (store_id, period_year, period_month, created_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [storeId, year, month, req.user.id],
    );
    await fillRun(client, created.rows[0].id, storeId);
    await client.query('COMMIT');
    const run = await loadRun(storeId, created.rows[0].id);
    await logActivity(pool, {
      userId: req.user.id,
      storeId,
      action: 'payroll_run_created',
      description: { run_id: run.id, period: `${year}-${String(month).padStart(2, '0')}`, employees: run.items.length },
    });
    return res.status(201).json({ message: t('pay_run_created', lang), run });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return res.status(409).json({ message: t('pay_run_exists', lang) });
    console.error('Create pay run error:', error.message);
    return respondWithError(req, res, 500, 'server_error');
  } finally {
    client.release();
  }
};

export const rebuildRun = async (req, res) => {
  const lang = langOf(req);
  const storeId = storeOf(req);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(
      'SELECT id, status FROM payroll_runs WHERE id = $1 AND store_id = $2 FOR UPDATE',
      [req.params.id, storeId],
    );
    if (!current.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: t('pay_run_not_found', lang) });
    }
    if (current.rows[0].status === 'paid') {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: t('pay_run_already_paid', lang) });
    }
    await fillRun(client, req.params.id, storeId);
    await client.query('COMMIT');
    return res.json({ message: t('pay_run_rebuilt', lang), run: await loadRun(storeId, req.params.id) });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Rebuild pay run error:', error.message);
    return respondWithError(req, res, 500, 'server_error');
  } finally {
    client.release();
  }
};

export const markRunPaid = async (req, res) => {
  const lang = langOf(req);
  const storeId = storeOf(req);
  try {
    const updated = await pool.query(
      `UPDATE payroll_runs
       SET status = 'paid', paid_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND store_id = $2 AND status = 'draft'
       RETURNING id`,
      [req.params.id, storeId],
    );
    if (!updated.rows[0]) {
      const exists = await pool.query('SELECT status FROM payroll_runs WHERE id = $1 AND store_id = $2', [req.params.id, storeId]);
      if (!exists.rows[0]) return res.status(404).json({ message: t('pay_run_not_found', lang) });
      return res.status(400).json({ message: t('pay_run_already_paid', lang) });
    }
    await logActivity(pool, { userId: req.user.id, storeId, action: 'payroll_run_paid', description: { run_id: req.params.id } });
    return res.json({ message: t('pay_run_marked_paid', lang), run: await loadRun(storeId, req.params.id) });
  } catch (error) {
    console.error('Mark pay run paid error:', error.message);
    return respondWithError(req, res, 500, 'server_error');
  }
};

export const removeRun = async (req, res) => {
  const lang = langOf(req);
  const storeId = storeOf(req);
  try {
    const removed = await pool.query(
      `DELETE FROM payroll_runs WHERE id = $1 AND store_id = $2 AND status = 'draft' RETURNING id`,
      [req.params.id, storeId],
    );
    if (!removed.rows[0]) {
      const exists = await pool.query('SELECT status FROM payroll_runs WHERE id = $1 AND store_id = $2', [req.params.id, storeId]);
      if (!exists.rows[0]) return res.status(404).json({ message: t('pay_run_not_found', lang) });
      return res.status(400).json({ message: t('pay_run_already_paid', lang) });
    }
    return res.json({ message: t('pay_run_deleted', lang) });
  } catch (error) {
    console.error('Delete pay run error:', error.message);
    return respondWithError(req, res, 500, 'server_error');
  }
};
