/**
 * Three packages: Standard, Growth, and Business.
 * Monthly and yearly subscriptions include maintenance.
 * A lifetime licence is paid once; after the included first year, only the yearly maintenance fee is due.
 * Also allows billing cycles lifetime and maintenance.
 */

const PLANS = [
  {
    code: 'STARTER',
    name: 'Standard',
    description: 'One shop. Sales, stock, and receipts.',
    monthly: 35000,
    lifetime: 700000,
    maintenance: 84000,
    metadata: {
      maxUsers: 3,
      maxStores: 1,
      lifetimeAmount: 700000,
      maintenanceAmount: 84000,
      features: {
        en: ['1 store and 3 users', 'Sales, receipts, customers, and expenses', 'Inventory, purchases, and credit sales'],
        sw: ['Duka 1 na watumiaji 3', 'Mauzo, risiti, wateja, na matumizi', 'Stoo, manunuzi, na mauzo ya mkopo'],
      },
      limits: {
        en: ['No extra stores or stock transfers', 'No BizTrack AI', 'One selling price'],
        sw: ['Hakuna maduka ya ziada wala uhamisho wa stoo', 'Hakuna BizTrack AI', 'Bei moja ya kuuza'],
      },
    },
  },
  {
    code: 'BUSINESS',
    name: 'Growth',
    description: 'A few branches, transfers, and full reports.',
    monthly: 65000,
    lifetime: 1300000,
    maintenance: 156000,
    metadata: {
      maxUsers: 10,
      maxStores: 3,
      lifetimeAmount: 1300000,
      maintenanceAmount: 156000,
      features: {
        en: ['3 stores and 10 users', 'Everything in Standard', 'Stock transfers, price categories, full reports, and cloud backup'],
        sw: ['Maduka 3 na watumiaji 10', 'Vyote vya Standard', 'Uhamisho wa stoo, makundi ya bei, ripoti kamili, na nakala ya wingu'],
      },
      limits: {
        en: ['No BizTrack AI'],
        sw: ['Hakuna BizTrack AI'],
      },
    },
  },
  {
    code: 'ENTERPRISE',
    name: 'Business',
    description: 'Many branches, with BizTrack AI.',
    monthly: 120000,
    lifetime: 2400000,
    maintenance: 288000,
    metadata: {
      maxUsers: 999,
      maxStores: 10,
      lifetimeAmount: 2400000,
      maintenanceAmount: 288000,
      features: {
        en: ['10 stores and unlimited users', 'Everything in Growth', 'BizTrack AI and priority support'],
        sw: ['Maduka 10 na watumiaji bila kikomo', 'Vyote vya Growth', 'BizTrack AI na msaada wa kipaumbele'],
      },
      limits: {
        en: ['Stores beyond 10 are arranged separately'],
        sw: ['Maduka zaidi ya 10 hupangwa kivyake'],
      },
    },
  },
];

async function allowCycles(queryInterface) {
  await queryInterface.sequelize.query(`
    ALTER TABLE store_subscriptions DROP CONSTRAINT IF EXISTS store_subscriptions_current_cycle_check;
    ALTER TABLE store_subscriptions
      ADD CONSTRAINT store_subscriptions_current_cycle_check
      CHECK (current_cycle IS NULL OR current_cycle IN ('monthly', 'quarterly', 'annual', 'lifetime'));
    ALTER TABLE subscription_transactions DROP CONSTRAINT IF EXISTS subscription_transactions_billing_cycle_check;
    ALTER TABLE subscription_transactions
      ADD CONSTRAINT subscription_transactions_billing_cycle_check
      CHECK (billing_cycle IN ('monthly', 'quarterly', 'annual', 'lifetime', 'maintenance'));
  `);
}

export async function up(queryInterface) {
  await allowCycles(queryInterface);
  for (const plan of PLANS) {
    const annual = Math.round(plan.monthly * 12 * 0.85);
    await queryInterface.sequelize.query(
      `INSERT INTO subscription_plans (code, name, description, monthly_amount, annual_amount, currency, is_active, metadata)
       VALUES ($1, $2, $3, $4, $5, 'TZS', true, $6::jsonb)
       ON CONFLICT (code) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         monthly_amount = EXCLUDED.monthly_amount,
         annual_amount = EXCLUDED.annual_amount,
         currency = 'TZS',
         is_active = true,
         metadata = EXCLUDED.metadata,
         updated_at = NOW()`,
      { bind: [plan.code, plan.name, plan.description, plan.monthly, annual, JSON.stringify(plan.metadata)] },
    );
  }
}

export async function down(queryInterface) {
  await queryInterface.sequelize.query(`
    UPDATE subscription_plans SET
      name = 'Starter', description = 'Starter SaaS plan', monthly_amount = 35000, annual_amount = 357000,
      metadata = '{"maxUsers": 5, "maxStores": 1}'::jsonb, updated_at = NOW()
    WHERE code = 'STARTER';
    UPDATE subscription_plans SET
      name = 'Business', description = 'Business SaaS plan', monthly_amount = 75000, annual_amount = 765000,
      metadata = '{"maxUsers": 20, "maxStores": 5}'::jsonb, updated_at = NOW()
    WHERE code = 'BUSINESS';
    UPDATE subscription_plans SET
      name = 'Enterprise', description = 'Enterprise SaaS plan', monthly_amount = 150000, annual_amount = 1530000,
      metadata = '{"maxUsers": 999, "maxStores": 999}'::jsonb, updated_at = NOW()
    WHERE code = 'ENTERPRISE';
  `);
}
