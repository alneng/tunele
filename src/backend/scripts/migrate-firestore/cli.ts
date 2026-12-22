import { parseArgs } from "node:util";
import { UsageError, type DirectDatabase } from "../lib/direct-db";
import { load, type LoadSummary } from "./load";
import { formatLoadSummary, formatReport, formatValidation } from "./report";
import { transform } from "./transform";
import type { FirestoreExport } from "./types";
import { validate, type ValidationResult } from "./validate";

export const USAGE = [
  "Usage:",
  "  tsx scripts/migrate-firestore/index.ts --dry-run --archive <file outside the repo> [--verbose]",
  "  DATABASE_DIRECT_URL=... tsx scripts/migrate-firestore/index.ts --archive <file outside the repo> --confirm <database host> [--verbose]",
].join("\n");

export type CliDeps = {
  openDatabase: (confirmHost: string) => DirectDatabase;
  readFirestore: () => Promise<FirestoreExport>;
  /** Returns the real archive path, or throws when it is unsafe. */
  resolveArchivePath: (file: string) => string;
  writeArchive: (target: string, source: FirestoreExport, exportedAt: Date) => void;
  now: () => Date;
  log: (text: string) => void;
  error: (text: string) => void;
};

class ValidationFailed extends Error {
  constructor(
    readonly summary: LoadSummary,
    readonly validation: ValidationResult,
  ) {
    super("validation failed");
  }
}

/** Runs the command and returns its exit code: 0 success, 1 failure, 2 bad invocation. */
export async function run(argv: string[], deps: CliDeps): Promise<number> {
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
    deps.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const dryRun = values["dry-run"] === true;
  const verbose = values.verbose === true;

  if (!values.archive) {
    deps.error(`--archive <file> is required.\n${USAGE}`);
    return 2;
  }
  if (!dryRun && !values.confirm) {
    deps.error(`--confirm <database host> is required to load.\n${USAGE}`);
    return 2;
  }

  // Check the path before reading Firestore, so a bad path fails without touching the source.
  const archivePath = deps.resolveArchivePath(values.archive);

  let database: DirectDatabase | null = null;
  if (!dryRun) {
    try {
      database = deps.openDatabase(values.confirm!);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      deps.error(`${error.message}\n${USAGE}`);
      return 2;
    }
    deps.log(`Target: ${database.host}/${database.database}`);
  }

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

    let summary: LoadSummary;
    let validation: ValidationResult;
    try {
      ({ summary, validation } = await database.db.transaction(async (tx) => {
        const summary = await load(tx, result.rows);
        const validation = await validate(tx, source, result);
        if (!validation.ok) throw new ValidationFailed(summary, validation);
        return { summary, validation };
      }));
    } catch (error) {
      if (!(error instanceof ValidationFailed)) throw error;
      ({ summary, validation } = error);
    }

    deps.log(`\n${formatLoadSummary(summary)}`);
    deps.log(`\n${formatValidation(validation)}`);
    if (!validation.ok) deps.log("Rolled back: the database is unchanged.");
    deps.log(`\nElapsed: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return validation.ok ? 0 : 1;
  } finally {
    await database?.close();
  }
}
