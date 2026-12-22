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
}).then((code) => process.exit(code));
