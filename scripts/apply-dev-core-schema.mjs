import { existsSync, readFileSync } from "node:fs";
import { Pool } from "pg";
if (existsSync(".env")) process.loadEnvFile(".env");
else if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL missing from .env/.dev.vars.");
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10000 });
const client = await pool.connect();
try {
  const target = await client.query("SELECT current_database() AS database, current_schema() AS schema");
  console.log("Completing development schema:", target.rows[0].database, target.rows[0].schema);
  await client.query("BEGIN");
  await client.query(readFileSync("prisma/dev-core-schema.sql", "utf8"));
  await client.query("COMMIT");
  console.log("Core schema additions committed; existing payment and receipt tables/data were preserved.");
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error("Core schema migration failed; transaction rolled back.", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
