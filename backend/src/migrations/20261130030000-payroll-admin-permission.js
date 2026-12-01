/**
 * Store admins prepare payroll as well as owners.
 * Owners already received these permissions in the payroll migration.
 */

export async function up(queryInterface) {
  await queryInterface.sequelize.query(`
    INSERT INTO role_permissions (role_id, permission_id, store_id)
    SELECT DISTINCT su.role_id, p.id, su.store_id
    FROM store_users su
    JOIN roles r ON r.id = su.role_id
    JOIN permissions p ON p.name IN ('view_payroll', 'manage_payroll')
    WHERE LOWER(r.name) = 'admin' AND su.store_id IS NOT NULL
    ON CONFLICT (role_id, permission_id, store_id) DO NOTHING;
  `);
}

export async function down(queryInterface) {
  await queryInterface.sequelize.query(`
    DELETE FROM role_permissions rp
    USING roles r, permissions p
    WHERE rp.role_id = r.id
      AND rp.permission_id = p.id
      AND LOWER(r.name) = 'admin'
      AND p.name IN ('view_payroll', 'manage_payroll');
  `);
}
