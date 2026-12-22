import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { buildRepos, type DbExecutor, type Repos } from "@/db/registry";
import * as schema from "@/db/schema";

/** A mistake in how the script was invoked; the caller prints the message and exits 2. */
export class UsageError extends Error {}

export type DatabaseTarget = { host: string; database: string };

/**
 * The host and database a connection URL points at, for printing and for the --confirm check.
 * Never echoes the URL itself, which holds the password.
 */
export function databaseTarget(url: string): DatabaseTarget {
  const invalid = new UsageError(
    "DATABASE_DIRECT_URL is not a valid URL (check for quotes or spaces)",
  );
  // URL trims surrounding whitespace but pg does not, so a padded value would pass here and then
  // connect somewhere else.
  if (url !== url.trim()) throw invalid;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw invalid;
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new UsageError("DATABASE_DIRECT_URL must be a postgres:// or postgresql:// URL");
  }
  return { host: parsed.hostname, database: decodeURIComponent(parsed.pathname.slice(1)) };
}

export type DirectDatabase = DatabaseTarget & {
  db: DbExecutor;
  repos: Repos;
  close: () => Promise<void>;
};

/**
 * Opens a connection to DATABASE_DIRECT_URL for a script that writes, but only when `confirmHost`
 * names the same host, so a URL left in the shell from another session can't be written to by
 * accident. The URL comes from the process environment, never from a .env file: drizzle.config.ts
 * loads .env, so a direct URL there would also become the migration target.
 */
export function openDirectDatabase(confirmHost: string | undefined): DirectDatabase {
  const url = process.env.DATABASE_DIRECT_URL;
  if (!url) {
    throw new UsageError("Set DATABASE_DIRECT_URL inline on the command line for this run");
  }
  const target = databaseTarget(url);
  if (confirmHost !== target.host) {
    throw new UsageError(`--confirm must name the database host: --confirm ${target.host}`);
  }

  // Nothing connects until the first query.
  const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 10_000 });
  // A dropped idle connection would otherwise crash the script with an unhandled "error" event.
  pool.on("error", () => {});
  const db = drizzle(pool, { schema });
  return { ...target, db, repos: buildRepos(db), close: () => pool.end() };
}
