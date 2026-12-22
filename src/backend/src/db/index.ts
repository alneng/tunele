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

// A client whose server connection drops (compute suspend, pooler restart) emits "error", idle or
// checked out; with no listener that is an uncaught exception and the process exits. The pool
// only listens on idle clients, so every client gets its own listener for its whole life.
pool.on("connect", (client) => {
  client.on("error", (error) => {
    Logger.warn("Postgres connection lost", { message: error.message });
  });
});
// The pool re-emits idle clients' errors on itself; the client listener above already logged them.
pool.on("error", () => {});

export const db = drizzle(pool, { schema });

export const repos = buildRepos(db);

/** Runs `fn` with repos bound to one transaction; commits when it resolves, rolls back when it throws. */
export function withTransaction<T>(fn: (txRepos: Repos) => Promise<T>): Promise<T> {
  return db.transaction((tx) => fn(buildRepos(tx)));
}

/** Ends the pool's connections; for shutdown and test teardown. */
export function closeDatabase(): Promise<void> {
  return pool.end();
}

export type { DbExecutor, Repos };
