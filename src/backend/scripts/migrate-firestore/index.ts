import { openDirectDatabase } from "../lib/direct-db";
import { findRepoRoot, resolveArchivePath, writeArchive } from "./archive";
import { run } from "./cli";
import { readFirestore } from "./source";

run(process.argv.slice(2), {
  openDatabase: openDirectDatabase,
  readFirestore,
  resolveArchivePath: (file) => resolveArchivePath(file, findRepoRoot()),
  writeArchive,
  now: () => new Date(),
  log: (text) => console.log(text),
  error: (text) => console.error(text),
}).then(
  (code) => process.exit(code),
  (error: unknown) => {
    // Message only: a stack or error object could carry document contents.
    console.error(
      `migrate-firestore failed: ${error instanceof Error ? error.message : "unknown error"}`,
    );
    process.exit(1);
  },
);
