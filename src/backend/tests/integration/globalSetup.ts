import { randomUUID } from "node:crypto";
import path from "node:path";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

const migrationsFolder = path.resolve(__dirname, "../../src/db/migrations");

export default async function globalSetup() {
  // Docker can publish the port on every interface, so don't use a guessable default password.
  const container = await new PostgreSqlContainer("postgres:18-alpine")
    .withPassword(randomUUID())
    .start();
  globalThis.__POSTGRES_CONTAINER__ = container;

  const url = container.getConnectionUri();
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    try {
      await migrate(drizzle(pool), { migrationsFolder });
    } finally {
      // Before the container stops: a dropped idle connection would crash setup and hide the error.
      await pool.end();
    }
  } catch (error) {
    // Jest skips global teardown when global setup throws.
    await container.stop();
    throw error;
  }

  // Workers inherit this process's env: the test config reads the URL, and the destructive
  // helpers refuse to run unless the container ID shows this setup started the database.
  process.env.TEST_DATABASE_URL = url;
  process.env.TEST_DATABASE_CONTAINER_ID = container.getId();
}
