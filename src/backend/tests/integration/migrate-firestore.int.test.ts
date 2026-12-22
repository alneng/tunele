import { sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/registry";
import { eligiblePositionsQuery } from "@/db/repos/playlists.repo";
import { playlists } from "@/db/schema";
import type { CliDeps } from "../../scripts/migrate-firestore/cli";
import { run } from "../../scripts/migrate-firestore/cli";
import { load } from "../../scripts/migrate-firestore/load";
import { transform } from "../../scripts/migrate-firestore/transform";
import type { FirestoreExport } from "../../scripts/migrate-firestore/types";
import { sessionRef, validate } from "../../scripts/migrate-firestore/validate";
import { getTestDb, tableNames } from "@test/helpers/pg";
import {
  EXPIRED_SESSION,
  LIVE_SESSION,
  LIVE_SESSION_V6,
  NOW,
  backfillSource,
  customPlaylist,
  entry,
  game,
  mainGame,
  mainSnapshot,
  sid,
  sourceOf,
} from "@test/fixtures/migrate-firestore.fixtures";

async function dump() {
  const tables: Record<string, string[]> = {};
  for (const name of tableNames) {
    const { rows } = await getTestDb().execute(sql`SELECT * FROM ${sql.identifier(name)}`);
    tables[name] = rows.map((row) => JSON.stringify(row)).sort();
  }
  return tables;
}

async function loadAndValidate(source: FirestoreExport) {
  const result = transform(source, NOW);
  const summary = await load(getTestDb(), result.rows);
  return { result, summary, validation: await validate(getTestDb(), source, result) };
}

const mainPlaylistId = sql`(SELECT id FROM playlists WHERE source = 'main')`;
const customPlaylistId = (key: string) =>
  sql`(SELECT id FROM playlists WHERE spotify_playlist_id = ${key})`;

describe("migrate-firestore load and validate", () => {
  it("loads the fixture export and validates it, allowing only the played duplicate position", async () => {
    const { result, summary, validation } = await loadAndValidate(backfillSource());

    expect(result.report.fatal).toEqual([]);
    expect(summary).toEqual(result.report.counts);
    expect(summary).toMatchObject({ users: 3, sessions: 2, playlists: 3, games: 6, gamePlays: 4 });
    expect(validation).toEqual({
      ok: true,
      failures: [],
      allowedExceptions: [{ playlist: "plDup", position: 2, spotifyId: sid("x") }],
      playableDespiteNullPreview: [],
    });
  });

  it("counts a main game without createdAt as played after its own day's reset", async () => {
    const source = sourceOf({
      allTracks: [
        mainSnapshot("2024-06-02 00:00:03", [entry("a"), entry("b", { playedBefore: true })]),
      ],
      gameTracks: [mainGame(game("b", 1, "2024-06-02"))],
    });

    const { result, validation } = await loadAndValidate(source);

    expect(result.rows.games[0].createdAt.getTime()).toBeGreaterThanOrEqual(
      result.rows.playlistResets[0].resetAt.getTime(),
    );
    const [{ id }] = await getTestDb().select({ id: playlists.id }).from(playlists);
    expect((await eligiblePositionsQuery(getTestDb(), id)).map((p) => p.position)).toEqual([0]);
    expect(validation.ok).toBe(true);
  });

  it("treats a Firestore entry without playedBefore as unplayed", async () => {
    const legacy = entry("a");
    delete (legacy as Partial<typeof legacy>).playedBefore;

    const { validation } = await loadAndValidate(
      sourceOf({ customPlaylists: [customPlaylist("plLegacy", { tracklist: [legacy] })] }),
    );

    expect(validation).toEqual({
      ok: true,
      failures: [],
      allowedExceptions: [],
      playableDespiteNullPreview: [],
    });
  });

  it.each([
    {
      allow: true,
      ok: true,
      failures: [],
      playable: [{ playlist: "plNull", position: 0, spotifyId: sid("m3") }],
    },
    {
      allow: false,
      ok: false,
      failures: [
        {
          check: "eligibility",
          ref: { playlist: "plNull", position: 0, spotifyId: sid("m3") },
          problem: "eligible in Postgres only",
        },
      ],
      playable: [],
    },
  ])(
    "classes a nullPreview position whose track has a preview elsewhere (allowed: $allow)",
    async ({ allow, ok, failures, playable }) => {
      const source = backfillSource();
      source.customPlaylists.push(
        customPlaylist("plNull", {
          tracklist: [entry("m3", { trackPreview: null, nullPreview: true })],
        }),
      );
      const result = transform(source, NOW);
      await load(getTestDb(), result.rows);

      const validation = await validate(getTestDb(), source, result, {
        allowPlayableDespiteNullPreview: allow,
      });

      expect(validation).toEqual({
        ok,
        failures,
        allowedExceptions: [{ playlist: "plDup", position: 2, spotifyId: sid("x") }],
        playableDespiteNullPreview: playable,
      });
    },
  );

  it("fails the row count when the transform skips a document without recording a drop", async () => {
    const source = backfillSource();
    const { rows, report } = transform(source, NOW);
    const result = {
      rows: { ...rows, sessions: rows.sessions.slice(1) },
      report: { ...report, counts: { ...report.counts, sessions: rows.sessions.length - 1 } },
    };
    await load(getTestDb(), result.rows);

    const validation = await validate(getTestDb(), source, result);

    expect(validation.failures).toEqual([
      {
        check: "rowCounts",
        table: "sessions",
        ref: { table: "sessions" },
        problem: "expected 2, found 1",
      },
    ]);
  });

  it("truncates, restarts identities and reproduces every table exactly on a second load", async () => {
    const source = backfillSource();
    await loadAndValidate(source);
    const first = await dump();

    const { validation } = await loadAndValidate(source);

    expect(validation.ok).toBe(true);
    expect(await dump()).toEqual(first);
  });

  it.each([
    {
      case: "a game's preview URL",
      corrupt: sql`UPDATE games SET preview_url = 'https://p.scdn.co/mp3-preview/other' WHERE playlist_id = ${mainPlaylistId} AND game_number = 2`,
      failures: [
        {
          check: "content",
          table: "games",
          ref: { playlist: "main", gameNumber: 2 },
          problem: "differs",
          fields: ["previewUrl"],
        },
        {
          check: "games",
          table: "games",
          ref: { playlist: "main", gameNumber: 2 },
          problem: "differs",
          fields: ["previewUrl"],
        },
      ],
    },
    {
      case: "a play's score",
      corrupt: sql`UPDATE game_plays SET score = 5 WHERE user_sub = 'sub-a' AND game_id = (SELECT id FROM games WHERE playlist_id = ${customPlaylistId("plGames")} AND game_number = 2)`,
      failures: [
        {
          check: "content",
          table: "gamePlays",
          ref: { userSub: "sub-a", playlist: "plGames", gameNumber: 2 },
          problem: "differs",
          fields: ["score"],
        },
        {
          check: "userApi",
          table: "gamePlays",
          ref: { userSub: "sub-a", playlist: "plGames", gameNumber: 2 },
          problem: "differs",
          fields: ["score"],
        },
      ],
    },
    {
      case: "a track's song",
      corrupt: sql`UPDATE tracks SET song = 'Other Song' WHERE spotify_id = ${sid("c3")}`,
      failures: [
        {
          check: "content",
          table: "tracks",
          ref: { spotifyId: sid("c3") },
          problem: "differs",
          fields: ["song"],
        },
      ],
    },
    {
      case: "a session's refresh token",
      corrupt: sql`UPDATE sessions SET google_refresh_token = 'other' WHERE session_id = ${LIVE_SESSION}`,
      failures: [
        {
          check: "content",
          table: "sessions",
          ref: { session: sessionRef(LIVE_SESSION) },
          problem: "differs",
          fields: ["googleRefreshToken"],
        },
      ],
    },
    {
      case: "a deleted playlist position",
      corrupt: sql`DELETE FROM playlist_tracks WHERE playlist_id = ${customPlaylistId("plGames")} AND position = 0`,
      failures: [
        {
          check: "rowCounts",
          table: "playlistTracks",
          ref: { table: "playlistTracks" },
          problem: "expected 10, found 9",
        },
        {
          check: "content",
          table: "playlistTracks",
          ref: { playlist: "plGames", position: 0 },
          problem: "missing",
        },
        {
          check: "eligibility",
          ref: { playlist: "plGames", position: 0, spotifyId: sid("c1") },
          problem: "eligible in Firestore only",
        },
      ],
    },
  ])("fails validation naming the row after corrupting $case", async ({ corrupt, failures }) => {
    const source = backfillSource();
    const result = transform(source, NOW);
    await load(getTestDb(), result.rows);

    await getTestDb().execute(corrupt);

    const validation = await validate(getTestDb(), source, result);
    expect(validation.ok).toBe(false);
    expect(validation.failures).toEqual(failures);
  });

  it("leaves every table as it was when a late table fails inside a transaction", async () => {
    const { result } = await loadAndValidate(backfillSource());
    const before = await dump();
    const rows = {
      ...result.rows,
      gamePlays: [...result.rows.gamePlays, { ...result.rows.gamePlays[0], gameNumber: 999 }],
    };

    await expect(getTestDb().transaction((tx) => load(tx, rows))).rejects.toThrow(
      `Unresolved game: ${result.rows.gamePlays[0].playlistKey}#999`,
    );
    expect(await dump()).toEqual(before);
  });
});

describe("migrate-firestore CLI", () => {
  function deps(source: FirestoreExport) {
    const output: string[] = [];
    const close = jest.fn().mockResolvedValue(undefined);
    const cliDeps: CliDeps = {
      openDatabase: () => ({
        host: "db.test",
        database: "test",
        db: getTestDb(),
        close,
      }),
      readFirestore: async () => source,
      resolveArchivePath: (file) => file,
      writeArchive: jest.fn(),
      now: () => NOW,
      log: (text) => output.push(text),
      error: (text) => output.push(text),
    };
    return { cliDeps, output: () => output.join("\n"), close };
  }

  const argv = ["--archive", "/outside/export.json", "--confirm", "db.test"];

  // A position marked nullPreview whose track has a preview elsewhere stays pickable in Postgres.
  function withPartialNullPreview(): FirestoreExport {
    const source = backfillSource();
    source.customPlaylists.push(
      customPlaylist("plNull", {
        tracklist: [entry("m3", { trackPreview: null, nullPreview: true })],
      }),
    );
    return source;
  }

  // Firestore calls the position played, but no game in that playlist used the track.
  function withPlayedFlagButNoGame(): FirestoreExport {
    const source = backfillSource();
    source.customPlaylists.push(
      customPlaylist("plNull", { tracklist: [entry("m3", { playedBefore: true })] }),
    );
    return source;
  }

  it("commits a position Postgres can pick despite a nullPreview flag, and lists it", async () => {
    const { cliDeps, output } = deps(withPartialNullPreview());

    expect(await run(argv, cliDeps)).toBe(0);

    expect(output()).toContain("Playable despite a Firestore nullPreview flag (1)");
    expect(output()).toContain(`playlist=plNull position=0 spotifyId=${sid("m3")}`);
  });

  it("loads, validates and commits, printing counts but no personal data", async () => {
    const { cliDeps, output, close } = deps(backfillSource());

    expect(await run(argv, cliDeps)).toBe(0);

    const printed = output();
    expect(printed).toContain("Target: db.test/test");
    expect(printed).toContain("Validation: passed");
    expect(printed).toMatch(/\nCommitted\.$/);
    expect(printed).toContain(`playlist=plDup position=2 spotifyId=${sid("x")}`);
    for (const secret of [
      "@example.com",
      "encrypted-refresh-token",
      LIVE_SESSION,
      LIVE_SESSION_V6,
      EXPIRED_SESSION,
      "Wrong Song",
    ]) {
      expect(printed).not.toContain(secret);
    }
    expect(close).toHaveBeenCalledTimes(1);
    const { rows } = await getTestDb().execute(sql`SELECT count(*)::int AS n FROM users`);
    expect(rows[0].n).toBe(3);
  });

  it("says the outcome is unknown when the commit is not confirmed", async () => {
    const { cliDeps, output } = deps(backfillSource());
    const db = getTestDb();
    const unconfirmedCommit = {
      transaction: async (callback: Parameters<typeof db.transaction>[0]) => {
        await db.transaction(callback);
        throw new Error("Connection terminated unexpectedly");
      },
    } as unknown as DbExecutor;
    cliDeps.openDatabase = () => ({
      host: "db.test",
      database: "test",
      db: unconfirmedCommit,
      close: jest.fn().mockResolvedValue(undefined),
    });

    expect(await run(argv, cliDeps)).toBe(1);

    expect(output()).toContain("\nOutcome unknown: the commit did not confirm.");
    expect(output()).toContain("Failed: Connection terminated unexpectedly");
  });

  it("rolls back a run that fails validation and exits 1, keeping the previous load", async () => {
    await loadAndValidate(backfillSource());
    const before = await dump();
    const { cliDeps, output, close } = deps(withPlayedFlagButNoGame());

    expect(await run(argv, cliDeps)).toBe(1);

    expect(output()).toContain("Validation: FAILED");
    expect(output()).toMatch(/\nRolled back: the database is unchanged\.$/);
    expect(output()).toContain(
      `playlist=plNull position=0 spotifyId=${sid("m3")}: eligible in Postgres only`,
    );
    expect(await dump()).toEqual(before);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
