import { existsSync, readFileSync } from "node:fs";
import { Pool } from "pg";

if (existsSync(".env")) process.loadEnvFile(".env");
else if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing from .env/.dev.vars.");
}

const sql = readFileSync("prisma/payment-audit-migration.sql", "utf8");
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 10000,
});

const client = await pool.connect();
try {
  const target = await client.query("SELECT current_database() AS database, current_schema() AS schema");
  console.log("Applying eMerchantLK API migration to configured DB:", target.rows[0].database, "schema:", target.rows[0].schema);
  const alreadyApplied = await client.query("SELECT to_regclass('public.\"PaymentRiskReport\"') AS reports, to_regclass('public.\"PaymentAuditEvent\"') AS audit");
  if (alreadyApplied.rows[0].reports || alreadyApplied.rows[0].audit) {
    throw new Error("Audit/risk tables already exist. Check schema before rerunning; migration is not intended to duplicate tables.");
  }
  await client.query("BEGIN");
  await client.query(sql);
  await client.query("COMMIT");
  console.log("Migration committed successfully.");
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error("Migration failed; transaction rolled back.", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
