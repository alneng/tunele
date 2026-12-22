import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { buildRepos, type DbExecutor, type Repos } from "@/db/registry";
import * as schema from "@/db/schema";
import { UsageError } from "./cli";

export type DatabaseTarget = { host: string; database: string };

// pg copies every query parameter over the URL's own parts, so `?host=` or `?port=` would connect
// somewhere --confirm never saw. These only tune TLS and the session; Neon's URLs use the first two.
const ALLOWED_PARAMS = [
  "sslmode",
  "channel_binding",
  "sslrootcert",
  "connect_timeout",
  "application_name",
];

// pg re-encodes a URL with spaces or stray % signs before parsing it, so it could read such a URL
// differently from the check here.
const NEEDS_REENCODING = / |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i;

/**
 * The host and database a connection URL points at, for printing and for the --confirm check.
 * Reads the host the way pg does. Never echoes the URL itself, which holds the password.
 */
export function databaseTarget(url: string): DatabaseTarget {
  const invalid = new UsageError(
    "DATABASE_DIRECT_URL is not a valid URL (check for quotes or spaces)",
  );
  // URL trims surrounding whitespace but pg does not, so a padded value would pass here and then
  // connect somewhere else.
  if (url !== url.trim() || NEEDS_REENCODING.test(url)) throw invalid;
  let parsed: URL;
  let host: string;
  try {
    parsed = new URL(url);
    host = decodeURIComponent(parsed.hostname.replace(/^\[(.+)\]$/, "$1"));
  } catch {
    throw invalid;
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new UsageError("DATABASE_DIRECT_URL must be a postgres:// or postgresql:// URL");
  }
  if ([...parsed.searchParams.keys()].some((key) => !ALLOWED_PARAMS.includes(key))) {
    throw new UsageError(
      `DATABASE_DIRECT_URL may only set these query parameters: ${ALLOWED_PARAMS.join(", ")}`,
    );
  }
  // An empty host falls back to PGHOST or localhost, and a path is a Unix socket.
  if (host === "" || host.includes("/")) {
    throw new UsageError("DATABASE_DIRECT_URL must name a network host");
  }
  return { host, database: decodeURIComponent(parsed.pathname.slice(1)) };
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
