import { asc, eq, sql } from "drizzle-orm";
import pg from "pg";
import { ROWS_PER_STATEMENT } from "@/db/batch";
import { GamePlaysRepo, type GamePlayInput } from "@/db/repos/gamePlays.repo";
import { gamePlays } from "@/db/schema";
import { sampleGuess as guess } from "@test/fixtures/game.fixtures";
import { getTestDb, waitUntilBlockedBy } from "@test/helpers/pg";
import { setupMainPlaylist } from "@test/helpers/setupMainPlaylist";
import { makeGame, makeGamePlay } from "@test/factories/games";
import { makePlaylist } from "@test/factories/playlists";
import { makeTrack } from "@test/factories/tracks";
import { makeUser } from "@test/factories/users";

const repo = new GamePlaysRepo(getTestDb());

const unfinished = { score: 1, hasStarted: true, hasFinished: false, guessList: [guess] };
const finished = { score: 2, hasStarted: true, hasFinished: true, guessList: [guess, guess] };

type PlayResult = typeof unfinished;

async function setup(gameCount: number) {
  const user = await makeUser();
  const refs = { playlistId: (await setupMainPlaylist()).id, trackId: (await makeTrack()).id };
  const gameIds: number[] = [];
  for (let i = 0; i < gameCount; i++) gameIds.push((await makeGame(refs)).id);
  return { userSub: user.googleSub, gameIds, refs };
}

// One statement instead of a factory call per game, for tests that need hundreds of games.
async function insertGames(refs: { playlistId: number; trackId: number }, count: number) {
  const { rows } = await getTestDb().execute<{ id: string }>(sql`
    INSERT INTO games (playlist_id, game_number, game_date, track_id, preview_url)
    SELECT ${refs.playlistId}, n, DATE '2000-01-01' + n, ${refs.trackId}, 'https://p.scdn.co/x'
    FROM generate_series(1, ${count}) AS n
    RETURNING id`);
  return rows.map((row) => Number(row.id));
}

function storedPlays(userSub: string) {
  return getTestDb()
    .select({
      gameId: gamePlays.gameId,
      score: gamePlays.score,
      hasStarted: gamePlays.hasStarted,
      hasFinished: gamePlays.hasFinished,
      guessList: gamePlays.guessList,
    })
    .from(gamePlays)
    .where(eq(gamePlays.userSub, userSub))
    .orderBy(asc(gamePlays.gameId));
}

describe("GamePlaysRepo.upsertMany", () => {
  // Scores differ so the stored row shows which side won.
  const stored = (result: PlayResult) => ({ ...result, score: 10 + result.score });

  it.each([
    { case: "a new result", before: null, incoming: unfinished, after: unfinished, written: 1 },
    {
      case: "unfinished over unfinished",
      before: stored(unfinished),
      incoming: unfinished,
      after: stored(unfinished),
      written: 0,
    },
    {
      case: "finished over unfinished",
      before: stored(unfinished),
      incoming: finished,
      after: finished,
      written: 1,
    },
    {
      case: "finished over finished",
      before: stored(finished),
      incoming: finished,
      after: stored(finished),
      written: 0,
    },
    {
      case: "unfinished over finished",
      before: stored(finished),
      incoming: unfinished,
      after: stored(finished),
      written: 0,
    },
  ])("stores $case and reports $written written", async ({ before, incoming, after, written }) => {
    const {
      userSub,
      gameIds: [gameId],
    } = await setup(1);
    if (before) await makeGamePlay({ userSub, gameId }, before);

    expect(await repo.upsertMany(userSub, [{ gameId, ...incoming }])).toBe(written);
    expect(await storedPlays(userSub)).toStrictEqual([{ gameId, ...after }]);
  });

  it("counts only the rows a mixed batch writes", async () => {
    const { userSub, gameIds } = await setup(3);
    const [replaced, kept, inserted] = gameIds;
    await makeGamePlay({ userSub, gameId: replaced }, stored(unfinished));
    await makeGamePlay({ userSub, gameId: kept }, stored(finished));
    const batch = gameIds.map((gameId) => ({ gameId, ...finished }));

    expect(await repo.upsertMany(userSub, batch)).toBe(2);
    expect(await storedPlays(userSub)).toStrictEqual([
      { gameId: replaced, ...finished },
      { gameId: kept, ...stored(finished) },
      { gameId: inserted, ...finished },
    ]);
    expect(await repo.upsertMany(userSub, batch)).toBe(0);
  });

  it("keeps the finished duplicate of a game, otherwise the first", async () => {
    const { userSub, gameIds } = await setup(3);
    const [finishedLater, bothUnfinished, bothFinished] = gameIds;
    const plays: GamePlayInput[] = [
      { gameId: finishedLater, ...unfinished },
      { gameId: finishedLater, ...finished },
      { gameId: bothUnfinished, ...unfinished, score: 3 },
      { gameId: bothUnfinished, ...unfinished, score: 4 },
      { gameId: bothFinished, ...finished, score: 5 },
      { gameId: bothFinished, ...finished, score: 6 },
    ];

    expect(await repo.upsertMany(userSub, plays)).toBe(3);
    expect(await storedPlays(userSub)).toStrictEqual([
      { gameId: finishedLater, ...finished },
      { gameId: bothUnfinished, ...unfinished, score: 3 },
      { gameId: bothFinished, ...finished, score: 5 },
    ]);
  });

  it("writes a batch that spans more than one statement", async () => {
    const { userSub, refs } = await setup(0);
    const count = ROWS_PER_STATEMENT + 1;
    const gameIds = await insertGames(refs, count);
    const plays = gameIds.map((gameId) => ({ gameId, ...finished, guessList: [] }));

    expect(await repo.upsertMany(userSub, plays)).toBe(count);
    expect(await storedPlays(userSub)).toHaveLength(count);
  });

  it("stores plays under the given user even when an input object names another", async () => {
    const { userSub, gameIds } = await setup(1);
    const victim = await makeUser();
    const hostile = { gameId: gameIds[0], ...finished, userSub: victim.googleSub, id: 999 };

    await repo.upsertMany(userSub, [hostile as GamePlayInput]);

    expect(await storedPlays(userSub)).toHaveLength(1);
    expect(await storedPlays(victim.googleSub)).toHaveLength(0);
    const [row] = await getTestDb().select({ id: gamePlays.id }).from(gamePlays);
    expect(row.id).not.toBe(999);
  });

  it("locks rows in game order, so it never deadlocks with a sync in the opposite order", async () => {
    const { userSub, refs } = await setup(0);
    const [first, middle, last] = await insertGames(refs, 3);
    const other = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await other.connect();
    try {
      const insertPlay = (gameId: number) =>
        other.query(
          `INSERT INTO game_plays (user_sub, game_id, score, has_started, has_finished, guess_list)
           VALUES ($1, $2, 0, true, false, '[]')`,
          [userSub, gameId],
        );
      const [{ pid }] = (await other.query("SELECT pg_backend_pid() AS pid")).rows;
      await other.query("BEGIN");
      await insertPlay(first);

      // Given newest first; an unsorted write would take `last` before waiting on `first`.
      const sync = repo.upsertMany(
        userSub,
        [last, middle, first].map((gameId) => ({ gameId, ...finished })),
      );
      await waitUntilBlockedBy(pid);
      await insertPlay(last);
      await other.query("COMMIT");

      await expect(sync).resolves.toBe(3);
    } finally {
      await other.end();
    }
  });

  it("writes nothing when a later chunk of the batch fails", async () => {
    const { userSub, refs } = await setup(0);
    const gameIds = await insertGames(refs, ROWS_PER_STATEMENT);
    // An unknown game sorts last, so its foreign-key failure lands in the second statement.
    const plays = [...gameIds, Math.max(...gameIds) + 1000].map((gameId) => ({
      gameId,
      ...finished,
    }));

    await expect(repo.upsertMany(userSub, plays)).rejects.toThrow();

    expect(await storedPlays(userSub)).toHaveLength(0);
  });

  it("returns 0 for no results", async () => {
    expect(await repo.upsertMany("no-such-user", [])).toBe(0);
  });
});

describe("GamePlaysRepo.listByUser", () => {
  it("returns the user's main and custom plays with their game number and playlist", async () => {
    const { userSub, refs } = await setup(0);
    const mainGame = await makeGame(refs);
    const customPlaylist = await makePlaylist();
    const customGame = await makeGame({ ...refs, playlistId: customPlaylist.id });
    await makeGamePlay({ userSub, gameId: mainGame.id }, unfinished);
    await makeGamePlay({ userSub, gameId: customGame.id }, finished);
    const other = await makeUser();
    await makeGamePlay({ userSub: other.googleSub, gameId: mainGame.id }, finished);

    const rows = await repo.listByUser(userSub);

    expect(rows.sort((a, b) => a.gameNumber - b.gameNumber)).toStrictEqual([
      { gameNumber: mainGame.gameNumber, source: "main", spotifyPlaylistId: null, ...unfinished },
      {
        gameNumber: customGame.gameNumber,
        source: "spotify",
        spotifyPlaylistId: customPlaylist.spotifyPlaylistId,
        ...finished,
      },
    ]);
  });
});
