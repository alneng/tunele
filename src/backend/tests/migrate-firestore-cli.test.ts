import { UsageError } from "../scripts/lib/cli";
import type { DirectDatabase } from "../scripts/lib/direct-db";
import { run, type CliDeps } from "../scripts/migrate-firestore/cli";
import type { FirestoreExport } from "../scripts/migrate-firestore/types";
import { backfillSource, NOW, sourceOf } from "@test/fixtures/migrate-firestore.fixtures";
import { failedSessionsInsert, QUERY_ERROR_SECRETS } from "@test/fixtures/query-error.fixtures";

function fakeDatabase() {
  return {
    host: "db.test",
    database: "test",
    db: { transaction: jest.fn() },
    repos: {},
    close: jest.fn().mockResolvedValue(undefined),
  };
}

function deps(source: FirestoreExport = sourceOf({})) {
  const database = fakeDatabase();
  const errors: string[] = [];
  const cliDeps = {
    openDatabase: jest.fn(() => database as unknown as DirectDatabase),
    readFirestore: jest.fn(async () => source),
    resolveArchivePath: jest.fn((file: string) => file),
    writeArchive: jest.fn(),
    now: () => NOW,
    log: jest.fn(),
    error: (text: string) => errors.push(text),
  } satisfies CliDeps;
  return { cliDeps, database, errors };
}

describe("migrate-firestore CLI", () => {
  it.each([
    { case: "an unknown option", argv: ["--archive", "x", "--confirm", "h", "--force"] },
    { case: "a load without --archive", argv: ["--confirm", "h"] },
    { case: "a load without --confirm", argv: ["--archive", "x"] },
    { case: "a dry run without --archive", argv: ["--dry-run"] },
  ])("exits 2 on $case before opening a database or reading Firestore", async ({ argv }) => {
    const { cliDeps, errors } = deps();

    expect(await run(argv, cliDeps)).toBe(2);

    expect(errors.join("\n")).toContain("Usage:");
    expect(cliDeps.openDatabase).not.toHaveBeenCalled();
    expect(cliDeps.readFirestore).not.toHaveBeenCalled();
  });

  it("exits 2 without reading Firestore when the database refuses the --confirm host", async () => {
    const { cliDeps, errors } = deps();
    cliDeps.openDatabase.mockImplementation(() => {
      throw new UsageError("--confirm must name the database host: --confirm db.test");
    });

    expect(await run(["--archive", "x", "--confirm", "other"], cliDeps)).toBe(2);

    expect(errors.join("\n")).toContain("--confirm must name the database host");
    expect(cliDeps.readFirestore).not.toHaveBeenCalled();
  });

  it("runs a dry run without opening a database, even with --confirm", async () => {
    const { cliDeps } = deps();

    expect(await run(["--dry-run", "--archive", "x", "--confirm", "db.test"], cliDeps)).toBe(0);

    expect(cliDeps.openDatabase).not.toHaveBeenCalled();
    expect(cliDeps.writeArchive).toHaveBeenCalledWith("x", expect.anything(), NOW);
  });

  it("exits 1 on a fatal transform issue without starting a transaction, and closes the pool", async () => {
    const { cliDeps, database } = deps(sourceOf({ allTracks: [] }));

    expect(await run(["--archive", "x", "--confirm", "db.test"], cliDeps)).toBe(1);

    expect(cliDeps.log).toHaveBeenCalledWith("Target: db.test/test");
    expect(cliDeps.log).toHaveBeenCalledWith(expect.stringContaining("no_main_tracklist"));
    expect(database.db.transaction).not.toHaveBeenCalled();
    expect(database.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      case: "a failed query",
      error: failedSessionsInsert(),
      shown: "Failed: DrizzleQueryError (code 23505, table sessions, constraint sessions_pkey)",
      hidden: QUERY_ERROR_SECRETS,
    },
    {
      case: "an error the scripts raise on purpose",
      error: new Error("Unresolved game: main#999"),
      shown: "Failed: Unresolved game: main#999",
      hidden: [],
    },
    {
      case: "an error wrapping another",
      error: new Error("wrapper quoting player@example.com", { cause: new Error("inner") }),
      shown: "Failed: Error",
      hidden: ["player@example.com", "inner"],
    },
    {
      case: "a library error",
      error: new SyntaxError('"player@example.com" is not valid JSON'),
      shown: "Failed: SyntaxError",
      hidden: ["player@example.com"],
    },
  ])("exits 1 on $case during the load, printing only what is safe", async (c) => {
    const { cliDeps, database, errors } = deps(backfillSource());
    database.db.transaction.mockRejectedValue(c.error);

    expect(await run(["--archive", "x", "--confirm", "db.test"], cliDeps)).toBe(1);

    const printed = errors.join("\n");
    expect(printed).toContain(c.shown);
    for (const secret of c.hidden) expect(printed).not.toContain(secret);
    expect(printed).not.toMatch(/\n\s+at /);
    expect(database.close).toHaveBeenCalledTimes(1);
  });
});
