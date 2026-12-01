/**
 * Rename Growth → Pro and Business → Premium, and set the yearly maintenance fees.
 * Codes stay STARTER, BUSINESS, and ENTERPRISE so existing subscriptions keep their plan.
 * Monthly and lifetime prices are unchanged. Monthly and yearly subscriptions still have no extra maintenance fee.
 */

const PLANS = {
  STARTER: {
    name: 'Standard',
    description: 'One shop. Sales, stock, and receipts.',
    metadata: {
      maxUsers: 3,
      maxStores: 1,
      lifetimeAmount: 700000,
      maintenanceAmount: 70000,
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
  BUSINESS: {
    name: 'Pro',
    description: 'A few branches, transfers, and full reports.',
    metadata: {
      maxUsers: 10,
      maxStores: 3,
      lifetimeAmount: 1300000,
      maintenanceAmount: 100000,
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
  ENTERPRISE: {
    name: 'Premium',
    description: 'Many branches, with BizTrack AI.',
    metadata: {
      maxUsers: 999,
      maxStores: 10,
      lifetimeAmount: 2400000,
      maintenanceAmount: 150000,
      features: {
        en: ['10 stores and unlimited users', 'Everything in Pro', 'BizTrack AI and priority support'],
        sw: ['Maduka 10 na watumiaji bila kikomo', 'Vyote vya Pro', 'BizTrack AI na msaada wa kipaumbele'],
      },
      limits: {
        en: ['Stores beyond 10 are arranged separately'],
        sw: ['Maduka zaidi ya 10 hupangwa kivyake'],
      },
    },
  },
};

export async function up(queryInterface) {
  for (const [code, plan] of Object.entries(PLANS)) {
    await queryInterface.sequelize.query(
      `UPDATE subscription_plans
       SET name = $2, description = $3, metadata = $4::jsonb, updated_at = NOW()
       WHERE code = $1`,
      { bind: [code, plan.name, plan.description, JSON.stringify(plan.metadata)] },
    );
  }
}

export async function down(queryInterface) {
  await queryInterface.sequelize.query(`
    UPDATE subscription_plans SET name = 'Standard', description = 'One shop. Sales, stock, and receipts.',
      metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{maintenanceAmount}', '84000'), updated_at = NOW()
    WHERE code = 'STARTER';
    UPDATE subscription_plans SET name = 'Growth', description = 'A few branches, transfers, and full reports.',
      metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{maintenanceAmount}', '156000'), updated_at = NOW()
    WHERE code = 'BUSINESS';
    UPDATE subscription_plans SET name = 'Business', description = 'Many branches, with BizTrack AI.',
      metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{maintenanceAmount}', '288000'), updated_at = NOW()
    WHERE code = 'ENTERPRISE';
  `);
}
