import path from "node:path";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

// Jest's moduleNameMapper does not apply to global setup, hence the relative path.
const migrationsFolder = path.resolve(__dirname, "../../src/db/migrations");

export default async function globalSetup() {
  const container = await new PostgreSqlContainer("postgres:18-alpine").start();
  const url = container.getConnectionUri();

  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }

  // Workers inherit this process's env, so the test config picks up the container URL.
  process.env.TEST_DATABASE_URL = url;
  globalThis.__POSTGRES_CONTAINER__ = container;
}
