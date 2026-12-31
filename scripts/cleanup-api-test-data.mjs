import { existsSync } from "node:fs";
import { Pool } from "pg";
if (existsSync(".env")) process.loadEnvFile(".env");
else if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL missing.");
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10000 });
try {
  await pool.query("BEGIN");
  const merchants = await pool.query('SELECT "id" FROM "Merchant" WHERE "businessName" LIKE \'API-TEST-%\'');
  const ids = merchants.rows.map((row) => row.id);
  if (ids.length) {
    await pool.query('DELETE FROM "Payment" WHERE "merchantId" = ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM "InventoryItem" WHERE "merchantId" = ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM "User" WHERE "merchantId" = ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM "Merchant" WHERE "id" = ANY($1::text[])', [ids]);
  }
  const admins = await pool.query('DELETE FROM "User" WHERE "email" LIKE \'api-test-%-admin@example.invalid\'');
  await pool.query("COMMIT");
  console.log("Removed only tagged integration fixtures:", ids.length, "merchants and", admins.rowCount, "temporary admin accounts.");
} catch (error) {
  await pool.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await pool.end();
}
