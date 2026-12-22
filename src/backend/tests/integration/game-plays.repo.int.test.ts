import { asc, eq, sql } from "drizzle-orm";
import { GamePlaysRepo, type GamePlayInput } from "@/db/repos/gamePlays.repo";
import { gamePlays } from "@/db/schema";
import type { TrackGuess } from "@/types/game.types";
import { getTestDb } from "@test/helpers/pg";
import { setupMainPlaylist } from "@test/helpers/setupMainPlaylist";
import { makeGame, makeGamePlay } from "@test/factories/games";
import { makePlaylist } from "@test/factories/playlists";
import { makeTrack } from "@test/factories/tracks";
import { makeUser } from "@test/factories/users";

const repo = new GamePlaysRepo(getTestDb());

const guess: TrackGuess = {
  answer: { song: "Song", artists: ["Artist"], formattedString: "Song - Artist" },
  isCorrect: false,
  isSkipped: true,
  isArtist: false,
};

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

  // Drizzle builds SQL for this many rows slowly under ts-jest (plain Node needs under 1 s).
  it("writes more rows than one statement's parameter limit allows", async () => {
    const { userSub, refs } = await setup(0);
    // Six parameters per play: past 10,922 rows a single INSERT exceeds Postgres's 65,535.
    const count = 11_000;
    const { rows } = await getTestDb().execute<{ id: string }>(sql`
      INSERT INTO games (playlist_id, game_number, game_date, track_id, preview_url)
      SELECT ${refs.playlistId}, n, DATE '2000-01-01' + n, ${refs.trackId}, 'https://p.scdn.co/x'
      FROM generate_series(1, ${count}) AS n
      RETURNING id`);
    const plays = rows.map((row) => ({ gameId: Number(row.id), ...finished, guessList: [] }));

    expect(await repo.upsertMany(userSub, plays)).toBe(count);
    expect(await storedPlays(userSub)).toHaveLength(count);
  }, 30_000);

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
