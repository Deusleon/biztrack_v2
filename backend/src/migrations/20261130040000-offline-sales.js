/**
 * One row per sale made on a computer while it had no internet.
 * The same computer can send the sale again safely: the shop and the sale id
 * together are unique, so stock is deducted once.
 */

export async function up(queryInterface) {
  await queryInterface.sequelize.query(`
    CREATE TABLE IF NOT EXISTS offline_sales (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      device_id TEXT,
      client_sale_id TEXT NOT NULL,
      sold_at TIMESTAMPTZ,
      invoice_number TEXT,
      status TEXT NOT NULL DEFAULT 'applying',
      correction JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT offline_sales_once UNIQUE (store_id, client_sale_id)
    );
    CREATE INDEX IF NOT EXISTS offline_sales_store_idx ON offline_sales (store_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS offline_stock_corrections (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      product_id UUID,
      client_sale_id TEXT,
      device_id TEXT,
      quantity NUMERIC(14,3) NOT NULL,
      note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

export async function down(queryInterface) {
  await queryInterface.sequelize.query(`
    DROP TABLE IF EXISTS offline_stock_corrections;
    DROP TABLE IF EXISTS offline_sales;
  `);
}
