import { DrizzleQueryError } from "drizzle-orm";
import pg from "pg";

const SQL = 'insert into "sessions" ("id", "email", "ip") values ($1, $2, $3)';
const PARAMS = ["sess-4f1c9e", "player@example.com", "203.0.113.77"];
const PG_MESSAGE = 'invalid input syntax for type inet: "203.0.113.77"';
const DETAIL = "Key (id)=(sess-4f1c9e) already exists.";

/** Text a failed sessions insert carries that a CLI must never print. */
export const QUERY_ERROR_SECRETS = [SQL, ...PARAMS, PG_MESSAGE, DETAIL];

/** A failed insert as drizzle-orm reports it: the pg error is the cause. */
export function failedSessionsInsert(): DrizzleQueryError {
  const cause = new pg.DatabaseError(PG_MESSAGE, 0, "error");
  Object.assign(cause, {
    code: "23505",
    table: "sessions",
    constraint: "sessions_pkey",
    detail: DETAIL,
    where: `COPY sessions, line 1: "${PARAMS.join(",")}"`,
  });
  return new DrizzleQueryError(SQL, PARAMS, cause);
}
