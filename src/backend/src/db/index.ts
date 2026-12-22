import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import config from "@/config";
import Logger from "@/lib/logger";
import { buildRepos, type DbExecutor, type Repos } from "@/db/registry";
import * as schema from "@/db/schema";

// node-postgres opens connections lazily, so importing this module sends no queries.
// connectionTimeoutMillis defaults to 0 (wait forever) in node-postgres; bound it explicitly.
const pool = new pg.Pool({
  connectionString: config.database.url,
  max: 10,
  connectionTimeoutMillis: 10_000,
});

// An idle client whose server connection drops (compute suspend, pooler restart) surfaces here;
// without a listener the pool re-throws it as an uncaught exception and the process exits.
pool.on("error", (error) => {
  Logger.warn("Idle Postgres client error", { message: error.message });
});

export const db = drizzle(pool, { schema });

export const repos = buildRepos(db);

/** Runs `fn` with repos bound to one transaction; commits when it resolves, rolls back when it throws. */
export function withTransaction<T>(fn: (txRepos: Repos) => Promise<T>): Promise<T> {
  return db.transaction((tx) => fn(buildRepos(tx)));
}

export type { DbExecutor, Repos };
