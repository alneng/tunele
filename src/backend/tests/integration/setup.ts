import { closeDatabase } from "@/db";
import { clearMainPlaylistIdMemo } from "@/db/repos/playlists.repo";
import { assertTestDatabase, truncateAll } from "@test/helpers/pg";

// Fail at load, before any file-level hook can write through @/db.
assertTestDatabase();

// Every file shares one database and truncates it before each test, so parallel workers would
// wipe each other's rows.
if (process.env.JEST_WORKER_ID !== "1") {
  throw new Error("Run integration tests in band: yarn workspace backend test:int");
}

// Truncate rather than wrap each test in a rolled-back transaction: an outer transaction would
// turn the code's own transactions into savepoints and hide its commit behavior.
beforeEach(truncateAll);

// The main playlist's ID is cached per process, and truncation restarts IDs, so a stale cache
// would point the next test at the wrong row.
beforeEach(clearMainPlaylistIdMemo);

afterAll(closeDatabase);
