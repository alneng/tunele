import { parseArgs } from "node:util";
import { runCommand, UsageError } from "../lib/cli";
import type { DirectDatabase } from "../lib/direct-db";
import { load } from "./load";
import { formatReport, formatValidation } from "./report";
import { transform } from "./transform";
import type { FirestoreExport } from "./types";
import { validate, type ValidationResult } from "./validate";

const USAGE = [
  "Usage, from src/backend:",
  "  FIREBASE_SERVICE_ACCOUNT_KEY=<key JSON> yarn backfill --dry-run --archive <new file outside any git checkout> [--verbose]",
  "  FIREBASE_SERVICE_ACCOUNT_KEY=<key JSON> DATABASE_DIRECT_URL=<url> yarn backfill --archive <new file outside any git checkout> --confirm <database host> [--verbose]",
].join("\n");

export type CliDeps = {
  openDatabase: (confirmHost: string | undefined) => DirectDatabase;
  readFirestore: () => Promise<FirestoreExport>;
  /** Returns the real archive path, or throws when it is unsafe. */
  resolveArchivePath: (file: string) => string;
  writeArchive: (target: string, source: FirestoreExport, exportedAt: Date) => void;
  now: () => Date;
  log: (text: string) => void;
  error: (text: string) => void;
};

class ValidationFailed extends Error {
  constructor(readonly validation: ValidationResult) {
    super("validation failed");
  }
}

/** Runs the command and returns its exit code: 0 success, 1 failure, 2 bad invocation. */
export function run(argv: string[], deps: CliDeps): Promise<number> {
  return runCommand(USAGE, () => backfill(argv, deps), deps.error);
}

async function backfill(argv: string[], deps: CliDeps): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        "dry-run": { type: "boolean", default: false },
        archive: { type: "string" },
        confirm: { type: "string" },
        verbose: { type: "boolean", default: false },
      },
    }));
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const dryRun = values["dry-run"] === true;
  const verbose = values.verbose === true;

  if (!values.archive) throw new UsageError("--archive <file> is required.");

  // Check the path before reading Firestore, so a bad path fails without touching the source.
  const archivePath = deps.resolveArchivePath(values.archive);

  let database: DirectDatabase | null = null;
  if (!dryRun) {
    database = deps.openDatabase(values.confirm);
    deps.log(`Target: ${database.host}/${database.database}`);
  }

  // Printed on every exit from here on, so the operator always knows whether the database changed.
  let outcome = database ? "Nothing was loaded." : "Dry run: nothing was written to the database.";
  try {
    const started = Date.now();
    const now = deps.now();
    const source = await deps.readFirestore();
    deps.writeArchive(archivePath, source, now);
    deps.log(`Archived the raw documents to ${archivePath}`);

    const result = transform(source, now);
    deps.log(formatReport(result.report, verbose));
    if (result.report.fatal.length > 0) return 1;
    if (database === null) return 0;

    outcome = "Rolled back: the database is unchanged.";
    let validation: ValidationResult;
    let committing = false;
    try {
      validation = await database.db.transaction(async (tx) => {
        await load(tx, result.rows);
        const validation = await validate(tx, source, result);
        if (!validation.ok) throw new ValidationFailed(validation);
        committing = true;
        return validation;
      });
      outcome = "Committed.";
    } catch (error) {
      if (!(error instanceof ValidationFailed)) {
        // A connection lost during COMMIT may have committed on the server anyway.
        if (committing) {
          outcome =
            "Outcome unknown: the commit did not confirm. Check the database before running again.";
        }
        throw error;
      }
      validation = error.validation;
    }

    deps.log(`\n${formatValidation(validation)}`);
    deps.log(`\nElapsed: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return validation.ok ? 0 : 1;
  } finally {
    deps.log(`\n${outcome}`);
    await database?.close();
  }
}
