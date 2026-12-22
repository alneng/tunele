import fs from "node:fs";
import path from "node:path";
import { type DirectDatabase, openDirectDatabase } from "../scripts/lib/direct-db";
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
    openDatabase: jest.fn((_confirmHost?: string) => database as unknown as DirectDatabase),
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
    { case: "a dry run without --archive", argv: ["--dry-run"] },
  ])("exits 2 on $case before opening a database or reading Firestore", async ({ argv }) => {
    const { cliDeps, errors } = deps();

    expect(await run(argv, cliDeps)).toBe(2);

    expect(errors.join("\n")).toContain("Usage, from src/backend:");
    expect(cliDeps.openDatabase).not.toHaveBeenCalled();
    expect(cliDeps.readFirestore).not.toHaveBeenCalled();
  });

  it("prints usage naming the yarn script that runs this CLI", async () => {
    const { cliDeps, errors } = deps();
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"),
    );

    await run([], cliDeps);

    expect(errors.join("\n")).toContain("yarn backfill ");
    expect(packageJson.scripts.backfill).toContain("scripts/migrate-firestore/index.ts");
  });

  describe("against the direct connection's own --confirm check", () => {
    const original = process.env.DATABASE_DIRECT_URL;
    afterEach(() => {
      if (original === undefined) delete process.env.DATABASE_DIRECT_URL;
      else process.env.DATABASE_DIRECT_URL = original;
    });

    it.each([
      { case: "no --confirm", argv: ["--archive", "x"] },
      { case: "another host", argv: ["--archive", "x", "--confirm", "other"] },
    ])("exits 2 on $case without reading Firestore", async ({ argv }) => {
      process.env.DATABASE_DIRECT_URL = "postgresql://app:s3cret-pass@db.test/test";
      const { cliDeps, errors } = deps();
      cliDeps.openDatabase.mockImplementation(openDirectDatabase);

      expect(await run(argv, cliDeps)).toBe(2);

      expect(errors.join("\n")).toContain(
        "--confirm must name the database host: --confirm db.test",
      );
      expect(cliDeps.readFirestore).not.toHaveBeenCalled();
    });
  });

  it("runs a dry run without opening a database, even with --confirm", async () => {
    const { cliDeps } = deps();

    expect(await run(["--dry-run", "--archive", "x", "--confirm", "db.test"], cliDeps)).toBe(0);

    expect(cliDeps.openDatabase).not.toHaveBeenCalled();
    expect(cliDeps.writeArchive).toHaveBeenCalledWith("x", expect.anything(), NOW);
    expect(cliDeps.log).toHaveBeenLastCalledWith("\nDry run: nothing was written to the database.");
  });

  it("exits 1 on a fatal transform issue without starting a transaction, and closes the pool", async () => {
    const { cliDeps, database } = deps(sourceOf({ allTracks: [] }));

    expect(await run(["--archive", "x", "--confirm", "db.test"], cliDeps)).toBe(1);

    expect(cliDeps.log).toHaveBeenCalledWith("Target: db.test/test");
    expect(cliDeps.log).toHaveBeenCalledWith(expect.stringContaining("no_main_tracklist"));
    expect(database.db.transaction).not.toHaveBeenCalled();
    expect(cliDeps.log).toHaveBeenLastCalledWith("\nNothing was loaded.");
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
    expect(cliDeps.log).toHaveBeenLastCalledWith("\nRolled back: the database is unchanged.");
    expect(database.close).toHaveBeenCalledTimes(1);
  });
});
