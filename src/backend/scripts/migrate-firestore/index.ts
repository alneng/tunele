import { parseArgs } from "node:util";
import { findRepoRoot, resolveArchivePath, writeArchive } from "./archive";
import { formatReport } from "./report";
import { readFirestore } from "./source";
import { transform } from "./transform";

const USAGE =
  "Usage: tsx scripts/migrate-firestore/index.ts --dry-run --archive <file outside the repo> [--verbose]";

async function main(): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        "dry-run": { type: "boolean", default: false },
        archive: { type: "string" },
        verbose: { type: "boolean", default: false },
      },
    }));
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }

  if (!values["dry-run"]) {
    console.error(
      `Only --dry-run is supported for now; loading into Postgres is not implemented.\n${USAGE}`,
    );
    return 2;
  }
  if (!values.archive) {
    console.error(`--archive <file> is required.\n${USAGE}`);
    return 2;
  }

  // Check the path before reading Firestore, so a bad path fails without touching the source.
  const archivePath = resolveArchivePath(values.archive, findRepoRoot());

  const now = new Date();
  const source = await readFirestore();
  writeArchive(archivePath, source, now);
  console.log(`Archived the raw documents to ${archivePath}`);

  const { report } = transform(source, now);
  console.log(formatReport(report, values.verbose === true));
  return report.fatal.length > 0 ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    // Message only: a stack or error object could carry document contents.
    console.error(
      `migrate-firestore failed: ${error instanceof Error ? error.message : "unknown error"}`,
    );
    process.exit(1);
  },
);
