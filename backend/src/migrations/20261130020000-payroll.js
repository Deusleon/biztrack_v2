/**
 * Payroll tables, and the two permissions the Owner role needs to open them.
 * Payroll is a Premium feature. The package catalog already names it; this migration
 * only adds the records and gives existing owners the permission.
 */

export async function up(queryInterface) {
  await queryInterface.sequelize.query(`
    CREATE TABLE IF NOT EXISTS employees (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      phone TEXT,
      job_title TEXT,
      basic_salary NUMERIC(14,2) NOT NULL DEFAULT 0,
      nssf_member BOOLEAN NOT NULL DEFAULT true,
      tin TEXT,
      status BOOLEAN NOT NULL DEFAULT true,
      hired_on DATE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS employees_store_idx ON employees (store_id);

    CREATE TABLE IF NOT EXISTS payroll_runs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      period_year INTEGER NOT NULL,
      period_month INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      notes TEXT,
      created_by UUID,
      paid_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT payroll_runs_period_unique UNIQUE (store_id, period_year, period_month),
      CONSTRAINT payroll_runs_month_check CHECK (period_month BETWEEN 1 AND 12),
      CONSTRAINT payroll_runs_status_check CHECK (status IN ('draft', 'paid'))
    );

    CREATE TABLE IF NOT EXISTS payroll_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      run_id UUID NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
      employee_id UUID REFERENCES employees(id) ON DELETE SET NULL,
      full_name TEXT NOT NULL,
      job_title TEXT,
      basic_salary NUMERIC(14,2) NOT NULL DEFAULT 0,
      nssf NUMERIC(14,2) NOT NULL DEFAULT 0,
      employer_nssf NUMERIC(14,2) NOT NULL DEFAULT 0,
      paye NUMERIC(14,2) NOT NULL DEFAULT 0,
      net_pay NUMERIC(14,2) NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS payroll_items_run_idx ON payroll_items (run_id);

    INSERT INTO permissions (name, description, module, submodule, display_no)
    SELECT v.name, v.description, 'Payroll', 'Payroll', v.display_no
    FROM (VALUES
      ('view_payroll', 'View employees and pay runs', 220),
      ('manage_payroll', 'Add employees and prepare pay runs', 221)
    ) AS v(name, description, display_no)
    WHERE NOT EXISTS (SELECT 1 FROM permissions p WHERE p.name = v.name);

    INSERT INTO role_permissions (role_id, permission_id, store_id)
    SELECT DISTINCT su.role_id, p.id, su.store_id
    FROM store_users su
    JOIN roles r ON r.id = su.role_id
    JOIN permissions p ON p.name IN ('view_payroll', 'manage_payroll')
    WHERE LOWER(r.name) = 'owner' AND su.store_id IS NOT NULL
    ON CONFLICT (role_id, permission_id, store_id) DO NOTHING;

    UPDATE subscription_plans
    SET metadata = jsonb_set(
          metadata,
          '{features,en}',
          '["10 stores and unlimited users", "Everything in Pro", "Payroll, with PAYE and NSSF", "BizTrack AI and priority support"]'::jsonb
        ),
        updated_at = NOW()
    WHERE code = 'ENTERPRISE';

    UPDATE subscription_plans
    SET metadata = jsonb_set(
          metadata,
          '{features,sw}',
          '["Maduka 10 na watumiaji bila kikomo", "Vyote vya Pro", "Mishahara, pamoja na PAYE na NSSF", "BizTrack AI na msaada wa kipaumbele"]'::jsonb
        ),
        updated_at = NOW()
    WHERE code = 'ENTERPRISE';
  `);
}

export async function down(queryInterface) {
  await queryInterface.sequelize.query(`
    DELETE FROM role_permissions
    WHERE permission_id IN (SELECT id FROM permissions WHERE name IN ('view_payroll', 'manage_payroll'));
    DELETE FROM permissions WHERE name IN ('view_payroll', 'manage_payroll');
    DROP TABLE IF EXISTS payroll_items;
    DROP TABLE IF EXISTS payroll_runs;
    DROP TABLE IF EXISTS employees;
  `);
}
