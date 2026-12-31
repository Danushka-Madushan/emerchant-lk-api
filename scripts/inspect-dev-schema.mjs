import { existsSync } from "node:fs";
import { Pool } from "pg";
if (existsSync(".env")) process.loadEnvFile(".env");
else if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL missing.");
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10000 });
try {
  const target = await pool.query("SELECT current_database() AS db, current_schema() AS schema");
  const tables = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY table_name");
  const columns = await pool.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name IN ('Payment','Merchant','ReceiptSubmission','InventoryReservation') ORDER BY table_name, ordinal_position");
  console.log("Configured DB:", target.rows[0].db, "schema:", target.rows[0].schema);
  console.log("Tables:", tables.rows.map((r) => r.table_name).join(", ") || "(none)");
  console.log("Core columns:", columns.rows.map((r) => `${r.table_name}.${r.column_name}`).join(", ") || "(none)");
} finally {
  await pool.end();
}
