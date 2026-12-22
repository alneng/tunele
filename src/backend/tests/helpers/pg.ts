import { getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import config from "@/config";
import { db } from "@/db";
import * as schema from "@/db/schema";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// truncateAll wipes every table, so refuse anything but the throwaway test container.
function assertTestDatabase() {
  const url = config.database.url;
  if (config.env !== "test" || url !== process.env.TEST_DATABASE_URL) {
    throw new Error("Refusing to touch a database the integration setup did not start");
  }
  if (!LOCAL_HOSTS.has(new URL(url).hostname)) {
    throw new Error("Refusing to touch a non-local database from tests");
  }
}

const tableNames = (Object.values(schema) as unknown[])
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
