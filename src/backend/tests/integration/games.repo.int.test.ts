import { eq } from "drizzle-orm";
import { DateTime } from "luxon";
import pg from "pg";
import type { DbExecutor } from "@/db/registry";
import { GamesRepo } from "@/db/repos/games.repo";
import { games } from "@/db/schema";
import { countRows, getTestDb, waitUntilBlockedBy } from "@test/helpers/pg";
import { makeGame } from "@test/factories/games";
import { makePlaylist } from "@test/factories/playlists";
import { makeTrack } from "@test/factories/tracks";

const ZERO_STATS = [0, 0, 0, 0, 0, 0, 0];
const GAME_PREVIEW = "https://p.scdn.co/mp3-preview/for-this-game";

function datesFrom(start: string, n: number) {
  return Array.from(
    { length: n },
    (_, i) => DateTime.fromISO(start).plus({ days: i }).toISODate()!,
  );
}

function countGames(playlistId: number) {
  return countRows(games, eq(games.playlistId, playlistId));
}

describe("GamesRepo", () => {
  let repo: GamesRepo;
  let playlistId: number;
  let track: Awaited<ReturnType<typeof makeTrack>>;

  beforeEach(async () => {
    repo = new GamesRepo(getTestDb());
    playlistId = (await makePlaylist()).id;
    track = await makeTrack();
  });

  describe("getByDate", () => {
    it("returns the playlist's game for the date joined to its track, with the game's preview", async () => {
      const game = await makeGame(
        { playlistId, trackId: track.id },
        { gameNumber: 4, gameDate: "2025-03-01", previewUrl: GAME_PREVIEW },
      );
      const otherPlaylist = await makePlaylist();
      await makeGame(
        { playlistId: otherPlaylist.id, trackId: (await makeTrack()).id },
        { gameDate: "2025-03-01" },
      );

      expect(await repo.getByDate(playlistId, "2025-03-01")).toEqual({
        id: game.id,
        gameNumber: 4,
        gameDate: "2025-03-01",
        previewUrl: GAME_PREVIEW,
        stats: ZERO_STATS,
        createdAt: game.createdAt,
        spotifyId: track.spotifyId,
        song: track.song,
        artists: track.artists,
        albumCover: track.albumCover,
        spotifyExternalUrl: track.spotifyExternalUrl,
      });
    });

    it("returns null and incrementStats returns false for a date this playlist has no game on", async () => {
      const otherPlaylist = await makePlaylist();
      await makeGame(
        { playlistId: otherPlaylist.id, trackId: track.id },
        { gameDate: "2025-03-01" },
      );

      expect(await repo.getByDate(playlistId, "2025-03-01")).toBeNull();
      expect(await repo.incrementStats(playlistId, "2025-03-01", 3)).toBe(false);
      expect((await repo.getByDate(otherPlaylist.id, "2025-03-01"))?.stats).toEqual(ZERO_STATS);
    });
  });

  describe("insertOrGet", () => {
    it("creates game 1 with the given track and preview, then returns it for the same date", async () => {
      const first = await repo.insertOrGet(playlistId, "2025-03-01", track.id, GAME_PREVIEW);
      expect(first).toEqual({
        created: true,
        game: {
          id: expect.any(Number),
          gameNumber: 1,
          gameDate: "2025-03-01",
          previewUrl: GAME_PREVIEW,
          stats: ZERO_STATS,
          createdAt: expect.any(Date),
          spotifyId: track.spotifyId,
          song: track.song,
          artists: track.artists,
          albumCover: track.albumCover,
          spotifyExternalUrl: track.spotifyExternalUrl,
        },
      });

      const other = await makeTrack();
      const second = await repo.insertOrGet(playlistId, "2025-03-01", other.id, "https://other");
      expect(second).toEqual({ created: false, game: first.game });
      expect(await countGames(playlistId)).toBe(1);
    });

    it("numbers the next game after the playlist's highest number, ignoring gaps and other playlists", async () => {
      for (const gameNumber of [1, 2, 5]) {
        await makeGame({ playlistId, trackId: track.id }, { gameNumber });
      }
      const otherPlaylist = await makePlaylist();
      await makeGame({ playlistId: otherPlaylist.id, trackId: track.id }, { gameNumber: 10 });

      const { game } = await repo.insertOrGet(playlistId, "2030-01-01", track.id, GAME_PREVIEW);
      expect(game.gameNumber).toBe(6);
    });

    it("returns one row to concurrent calls for the same date, created by exactly one", async () => {
      const results = await Promise.all(
        Array.from({ length: 5 }, async () =>
          new GamesRepo(getTestDb()).insertOrGet(
            playlistId,
            "2025-03-01",
            (await makeTrack()).id,
            GAME_PREVIEW,
          ),
        ),
      );

      expect(results.filter((result) => result.created)).toHaveLength(1);
      expect(new Set(results.map((result) => result.game.id)).size).toBe(1);
      expect(await countGames(playlistId)).toBe(1);
    });

    it("gives concurrent calls for different dates distinct consecutive numbers", async () => {
      const dates = datesFrom("2025-03-01", 8);

      const results = await Promise.all(
        dates.map((date) =>
          new GamesRepo(getTestDb()).insertOrGet(playlistId, date, track.id, GAME_PREVIEW),
        ),
      );

      expect(results.every((result) => result.created)).toBe(true);
      expect(results.map((result) => result.game.gameNumber).sort((a, b) => a - b)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8,
      ]);
      expect(results.map((result) => result.game.gameDate)).toEqual(dates);
    });

    it("waits for the playlist row lock and numbers after the holder's committed game", async () => {
      const holder = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await holder.connect();
      try {
        const {
          rows: [{ pid }],
        } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        await holder.query("BEGIN");
        await holder.query("SELECT id FROM playlists WHERE id = $1 FOR UPDATE", [playlistId]);

        let settled = false;
        const pending = repo.insertOrGet(playlistId, "2025-03-02", track.id, GAME_PREVIEW);
        pending.then(
          () => (settled = true),
          () => (settled = true),
        );

        await waitUntilBlockedBy(pid);
        expect(settled).toBe(false);

        await holder.query(
          `INSERT INTO games (playlist_id, game_number, game_date, track_id, preview_url)
           VALUES ($1, 1, '2025-03-01', $2, 'https://held')`,
          [playlistId, track.id],
        );
        await holder.query("COMMIT");

        const { game, created } = await pending;
        expect(created).toBe(true);
        expect(game.gameNumber).toBe(2);
      } finally {
        await holder.end();
      }
    });

    it("timestamps a game after a reset recorded while it waited for the lock", async () => {
      const holder = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await holder.connect();
      try {
        const [{ pid }] = (await holder.query("SELECT pg_backend_pid() AS pid")).rows;
        await holder.query("BEGIN");
        await holder.query("SELECT id FROM playlists WHERE id = $1 FOR UPDATE", [playlistId]);

        const pending = repo.insertOrGet(playlistId, "2025-03-02", track.id, GAME_PREVIEW);
        await waitUntilBlockedBy(pid);
        const [{ reset_at }] = (
          await holder.query(
            "INSERT INTO playlist_resets (playlist_id, reset_at) VALUES ($1, clock_timestamp()) RETURNING reset_at",
            [playlistId],
          )
        ).rows;
        await holder.query("COMMIT");

        const { game } = await pending;
        expect(game.createdAt.getTime()).toBeGreaterThan(new Date(reset_at).getTime());
      } finally {
        await holder.end();
      }
    });
  });

  describe("incrementStats", () => {
    const date = "2025-03-01";

    beforeEach(async () => {
      await makeGame({ playlistId, trackId: track.id }, { gameDate: date });
    });

    it("maps score s to SQL stats[s + 1], which is JS index s", async () => {
      expect(await repo.incrementStats(playlistId, date, 0)).toBe(true);
      expect(await repo.incrementStats(playlistId, date, 6)).toBe(true);
      expect(await repo.incrementStats(playlistId, date, 6)).toBe(true);

      expect((await repo.getByDate(playlistId, date))?.stats).toEqual([1, 0, 0, 0, 0, 0, 2]);
    });

    it("loses no increments across 50 concurrent calls", async () => {
      await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          new GamesRepo(getTestDb()).incrementStats(playlistId, date, i % 7),
        ),
      );

      expect((await repo.getByDate(playlistId, date))?.stats).toEqual([8, 7, 7, 7, 7, 7, 7]);
    });

    it.each([-1, 7, 2.5, Number.NaN])(
      "rejects score %p and leaves stats untouched",
      async (score) => {
        await expect(repo.incrementStats(playlistId, date, score)).rejects.toThrow(RangeError);

        expect((await repo.getByDate(playlistId, date))?.stats).toEqual(ZERO_STATS);
      },
    );
  });

  describe("idsByNumber", () => {
    it("finds the game ID of each existing (playlist, number) pair and omits the rest", async () => {
      const one = await makeGame({ playlistId, trackId: track.id }, { gameNumber: 1 });
      await makeGame({ playlistId, trackId: track.id }, { gameNumber: 2 });
      const five = await makeGame({ playlistId, trackId: track.id }, { gameNumber: 5 });
      const otherPlaylist = await makePlaylist();
      const otherThree = await makeGame(
        { playlistId: otherPlaylist.id, trackId: track.id },
        { gameNumber: 3 },
      );
      // Requested for the first playlist only, so matching playlists and numbers separately
      // instead of as pairs would wrongly return it.
      await makeGame({ playlistId: otherPlaylist.id, trackId: track.id }, { gameNumber: 1 });

      const found = await repo.idsByNumber([
        { playlistId, gameNumber: 1 },
        { playlistId, gameNumber: 3 },
        { playlistId, gameNumber: 5 },
        { playlistId, gameNumber: 9 },
        { playlistId: otherPlaylist.id, gameNumber: 3 },
      ]);

      expect(found).toHaveLength(3);
      expect(found).toEqual(
        expect.arrayContaining([
          { playlistId, gameNumber: 1, id: one.id },
          { playlistId, gameNumber: 5, id: five.id },
          { playlistId: otherPlaylist.id, gameNumber: 3, id: otherThree.id },
        ]),
      );
    });

    it("returns nothing for no pairs without querying", async () => {
      const offline = new GamesRepo({} as DbExecutor);

      expect(await offline.idsByNumber([])).toEqual([]);
    });
  });
});
