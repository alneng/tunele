import { closeDatabase } from "@/db";
import { truncateAll } from "@test/helpers/pg";

// The container's first queries are slower than the default 5 s budget allows.
jest.setTimeout(30_000);

// Truncate rather than wrap each test in a rolled-back transaction: an outer transaction would
// turn the code's own transactions into savepoints and hide its commit behavior.
beforeEach(truncateAll);

afterAll(closeDatabase);
