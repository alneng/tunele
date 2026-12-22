import { getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import config from "@/config";
import { db } from "@/db";
import * as schema from "@/db/schema";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Throws unless the app's database is the throwaway container the integration setup started.
 * truncateAll wipes every table, and a shell-set TEST_DATABASE_URL must not be enough to aim it
 * at a real database.
 */
export function assertTestDatabase() {
  const url = config.database.url;
  if (
    config.env !== "test" ||
    !process.env.TEST_DATABASE_CONTAINER_ID ||
    url !== process.env.TEST_DATABASE_URL
  ) {
    throw new Error("Refusing to touch a database the integration setup did not start");
  }
  const parsed = new URL(url);
  // Query parameters can override the host the driver connects to, so allow none.
  if (!LOCAL_HOSTS.has(parsed.hostname) || parsed.search !== "" || parsed.pathname !== "/test") {
    throw new Error("Refusing to touch a database that is not the local test container");
  }
}

export const tableNames = (Object.values(schema) as unknown[])
  .filter((value): value is PgTable => is(value, PgTable))
  .map((table) => getTableName(table));

export function getTestDb() {
  assertTestDatabase();
  return db;
}

export async function truncateAll() {
  const tables = sql.join(
    tableNames.map((name) => sql.identifier(name)),
    sql`, `,
  );
  await getTestDb().execute(sql`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
}
