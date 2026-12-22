import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

// Postgres caps one statement at 65,535 bound parameters; 1,000 rows of up to seven columns
// stays far below it.
export const ROWS_PER_STATEMENT = 1000;

/** Splits rows into statement-sized slices, each with the index of its first row. */
export function* chunks<T>(rows: T[], size = ROWS_PER_STATEMENT): Generator<[number, T[]]> {
  if (!Number.isInteger(size) || size < 1) throw new RangeError(`Chunk size must be >= 1: ${size}`);
  for (let start = 0; start < rows.length; start += size) {
    yield [start, rows.slice(start, start + size)];
  }
}

/** The incoming value of `column` inside an ON CONFLICT DO UPDATE. */
export function excluded(column: AnyPgColumn) {
  return sql`excluded.${sql.identifier(column.name)}`;
}
