import { DrizzleQueryError } from "drizzle-orm";
import pg from "pg";

export const FAILED_QUERY = 'insert into "users" ("google_sub", "email") values ($1, $2)';
export const FAILED_QUERY_PARAMS = ["google-sub-secret", "person@example.com"];

/** A Drizzle query error wrapping a pg unique violation, as node-postgres raises it. */
export function makeDrizzleError(params: unknown[] = FAILED_QUERY_PARAMS) {
  const pgError = new pg.DatabaseError(
    'duplicate key value violates unique constraint "users_pkey"',
    120,
    "error",
  );
  Object.assign(pgError, {
    code: "23505",
    constraint: "users_pkey",
    table: "users",
    column: "google_sub",
    detail: `Key (google_sub)=(${params[0]}) already exists.`,
  });
  return new DrizzleQueryError(FAILED_QUERY, params, pgError);
}
