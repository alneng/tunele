import pg from "pg";

/** A mistake in how the script was invoked; printed with the usage, exit 2. */
export class UsageError extends Error {}

/** A refusal the operator can act on; printed as is, exit 1. */
export class OperatorError extends Error {}

const PG_FIELDS = ["code", "table", "column", "constraint"] as const;

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("code" in error)) return undefined;
  const { code } = error;
  return typeof code === "string" || typeof code === "number" ? String(code) : undefined;
}

/**
 * Names a failure without quoting data. A Drizzle query error's message lists every bound
 * parameter, and pg's messages and `detail` can echo the values that failed, so only the class
 * and pg's structural fields are printed. A plain `Error` with no cause is one the scripts raise
 * themselves with text written for the operator, so its message is kept.
 */
export function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  if (Object.getPrototypeOf(error) === Error.prototype && error.cause === undefined) {
    return error.message;
  }
  const name = error.constructor.name;
  const database = [error, error.cause].find(
    (e): e is pg.DatabaseError => e instanceof pg.DatabaseError,
  );
  if (database) {
    const fields = PG_FIELDS.flatMap((field) => {
      const value = database[field];
      return value ? [`${field} ${value}`] : [];
    });
    return fields.length > 0 ? `${name} (${fields.join(", ")})` : name;
  }
  // Node and network errors carry a code such as ECONNREFUSED that tells the operator what failed.
  const code = errorCode(error) ?? errorCode(error.cause);
  return code ? `${name} (code ${code})` : name;
}

/** Runs a script's command and returns its exit code: 0 success, 1 failure, 2 bad invocation. */
export async function runCommand(
  usage: string,
  command: () => Promise<number | void>,
  printError: (text: string) => void = (text) => console.error(text),
): Promise<number> {
  try {
    return (await command()) ?? 0;
  } catch (error) {
    if (error instanceof UsageError) {
      printError(`${error.message}\n${usage}`);
      return 2;
    }
    if (error instanceof OperatorError) {
      printError(error.message);
      return 1;
    }
    printError(`Failed: ${describeFailure(error)}`);
    return 1;
  }
}
