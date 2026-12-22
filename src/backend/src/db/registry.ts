import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";

// Kept free of app config so scripts can bind repos to their own (direct-URL) connection.

/** The root database or an open transaction; every repo runs against either. */
export type DbExecutor = PgDatabase<NodePgQueryResultHKT, Record<string, never>>;

export function buildRepos(_exec: DbExecutor) {
  return {};
}

export type Repos = ReturnType<typeof buildRepos>;
