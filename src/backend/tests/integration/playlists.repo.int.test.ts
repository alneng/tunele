import { asc, eq } from "drizzle-orm";
import pg from "pg";
import {
  clearMainPlaylistIdMemo,
  eligiblePositionsQuery,
  PlaylistsRepo,
} from "@/db/repos/playlists.repo";
import type { DbExecutor } from "@/db/registry";
import { playlistResets, playlists, playlistTracks } from "@/db/schema";
import { countRows, dbNow, getTestDb, waitUntilBlockedBy } from "@test/helpers/pg";
import { setupMainPlaylist } from "@test/helpers/setupMainPlaylist";
import { makeGame } from "@test/factories/games";
import { makePlaylist, makePlaylistReset, makePlaylistTrack } from "@test/factories/playlists";
import { makeTrack } from "@test/factories/tracks";

const HOUR = 60 * 60 * 1000;
const EARLIER_RESET = new Date("2024-01-01T00:00:00Z");
const LATEST_RESET = new Date("2024-06-01T00:00:00Z");
const at = (base: Date, offset: number) => new Date(base.getTime() + offset);
const unavailable = { previewUnavailable: true, previewUrl: null };

const repo = () => new PlaylistsRepo(getTestDb());

async function eligible(playlistId: number) {
  const rows = await eligiblePositionsQuery(getTestDb(), playlistId);
  return rows.sort((a, b) => a.position - b.position);
}

function countResets(playlistId: number) {
  return countRows(playlistResets, eq(playlistResets.playlistId, playlistId));
}

async function positions(playlistId: number) {
  return getTestDb()
    .select({ position: playlistTracks.position, trackId: playlistTracks.trackId })
    .from(playlistTracks)
    .where(eq(playlistTracks.playlistId, playlistId))
    .orderBy(asc(playlistTracks.position));
}

describe("eligibility", () => {
  it.each([
    { case: "a never-played track", playedAt: null, eligible: true },
    { case: "a track played only before the latest reset", playedAt: -HOUR, eligible: true },
    { case: "a track played after the latest reset", playedAt: HOUR, eligible: false },
    { case: "a track played on the latest reset instant", playedAt: 0, eligible: false },
    {
      case: "a track played only in another playlist",
      playedAt: HOUR,
      eligible: true,
      elsewhere: true,
    },
    { case: "a track with no preview", playedAt: null, eligible: false, track: unavailable },
  ])("treats $case as eligible: $eligible", async (c) => {
    const playlist = await makePlaylist();
    const track = await makeTrack(c.track);
    await makePlaylistTrack(playlist.id, 0, track.id);
    await makePlaylistReset(playlist.id, { resetAt: EARLIER_RESET });
    await makePlaylistReset(playlist.id, { resetAt: LATEST_RESET });
    if (c.playedAt !== null) {
      const playlistId = c.elsewhere ? (await makePlaylist()).id : playlist.id;
      await makeGame(
        { playlistId, trackId: track.id },
        { createdAt: at(LATEST_RESET, c.playedAt) },
      );
    }

    const picked = await repo().pickCandidate(playlist.id, false);

    if (c.eligible) {
      expect(await eligible(playlist.id)).toEqual([{ position: 0, trackId: track.id }]);
      expect(picked).toEqual({
        track: {
          id: track.id,
          spotifyId: track.spotifyId,
          previewUrl: track.previewUrl,
          previewUnavailable: track.previewUnavailable,
          song: track.song,
          artists: track.artists,
          albumCover: track.albumCover,
          spotifyExternalUrl: track.spotifyExternalUrl,
        },
        didReset: false,
      });
    } else {
      expect(await eligible(playlist.id)).toEqual([]);
      expect(picked).toBeNull();
    }
  });

  it("counts any game as played when the playlist was never reset", async () => {
    const playlist = await makePlaylist();
    const track = await makeTrack();
    await makePlaylistTrack(playlist.id, 0, track.id);
    await makeGame(
      { playlistId: playlist.id, trackId: track.id },
      { createdAt: new Date("2000-01-01T00:00:00Z") },
    );

    expect(await eligible(playlist.id)).toEqual([]);
  });

  it("offers a duplicate track at both positions until it is played, then at neither", async () => {
    const playlist = await makePlaylist();
    const repeated = await makeTrack();
    const other = await makeTrack();
    await makePlaylistTrack(playlist.id, 0, repeated.id);
    await makePlaylistTrack(playlist.id, 1, other.id);
    await makePlaylistTrack(playlist.id, 2, repeated.id);

    expect(await eligible(playlist.id)).toEqual([
      { position: 0, trackId: repeated.id },
      { position: 1, trackId: other.id },
      { position: 2, trackId: repeated.id },
    ]);

    await makeGame({ playlistId: playlist.id, trackId: repeated.id });

    expect(await eligible(playlist.id)).toEqual([{ position: 1, trackId: other.id }]);
    expect((await repo().pickCandidate(playlist.id, false))?.track.id).toBe(other.id);
  });

  it("draws only from the positions the eligibility query returns", async () => {
    const playlist = await makePlaylist();
    const played = await makeTrack();
    const missing = await makeTrack(unavailable);
    const open = [await makeTrack(), await makeTrack(), await makeTrack()];
    for (const [position, track] of [played, missing, ...open].entries()) {
      await makePlaylistTrack(playlist.id, position, track.id);
    }
    await makeGame({ playlistId: playlist.id, trackId: played.id });

    const eligibleIds = new Set((await eligible(playlist.id)).map((row) => row.trackId));
    expect(eligibleIds).toEqual(new Set(open.map((track) => track.id)));

    const drawn = new Set<number>();
    for (let i = 0; i < 30; i++) {
      const picked = await repo().pickCandidate(playlist.id, false);
      drawn.add(picked!.track.id);
    }
    for (const id of drawn) expect(eligibleIds).toContain(id);
  });
});

describe("pickCandidate resets", () => {
  it.each([
    { case: "an exhausted playlist", resetAllowed: true, played: true, picks: true, resets: 2 },
    { case: "an exhausted playlist", resetAllowed: false, played: true, picks: false, resets: 1 },
    { case: "a playable playlist", resetAllowed: true, played: false, picks: true, resets: 1 },
  ])(
    "on $case with resetAllowed $resetAllowed leaves $resets reset(s)",
    async ({ resetAllowed, played, picks, resets }) => {
      const playlist = await makePlaylist();
      const track = await makeTrack();
      await makePlaylistTrack(playlist.id, 0, track.id);
      await makePlaylistReset(playlist.id, { resetAt: LATEST_RESET });
      if (played) {
        await makeGame(
          { playlistId: playlist.id, trackId: track.id },
          { createdAt: at(LATEST_RESET, HOUR) },
        );
      }

      const picked = await repo().pickCandidate(playlist.id, resetAllowed);

      expect(picked && { id: picked.track.id, didReset: picked.didReset }).toEqual(
        picks ? { id: track.id, didReset: resetAllowed && played } : null,
      );
      expect(await countResets(playlist.id)).toBe(resets);
    },
  );

  it.each([
    {
      case: "only unavailable tracks",
      setup: async (playlistId: number) =>
        makePlaylistTrack(playlistId, 0, (await makeTrack(unavailable)).id),
    },
    { case: "no tracks", setup: async () => {} },
  ])("rolls back the reset and returns null for $case", async ({ setup }) => {
    const playlist = await makePlaylist();
    await setup(playlist.id);

    expect(await repo().pickCandidate(playlist.id, true)).toBeNull();
    expect(await countResets(playlist.id)).toBe(0);
  });

  it("returns null for a playlist that does not exist", async () => {
    expect(await repo().pickCandidate(999_999, true)).toBeNull();
  });
});

describe("track lists", () => {
  it("replaceTracks rewrites only this playlist's positions, in order, keeping duplicates", async () => {
    const playlist = await makePlaylist();
    const bystander = await makePlaylist();
    const [a, b, c] = [await makeTrack(), await makeTrack(), await makeTrack()];
    for (let position = 0; position < 5; position++) {
      await makePlaylistTrack(playlist.id, position, a.id);
    }
    await makePlaylistTrack(bystander.id, 0, a.id);

    await repo().replaceTracks(playlist.id, [b.id, a.id, b.id, c.id]);

    expect(await positions(playlist.id)).toEqual([
      { position: 0, trackId: b.id },
      { position: 1, trackId: a.id },
      { position: 2, trackId: b.id },
      { position: 3, trackId: c.id },
    ]);
    expect(await positions(bystander.id)).toEqual([{ position: 0, trackId: a.id }]);

    await repo().replaceTracks(playlist.id, []);
    expect(await repo().countTracks(playlist.id)).toBe(0);
  });

  it("replaceTracks numbers positions continuously across insert batches", async () => {
    const playlist = await makePlaylist();
    const [a, b, c] = [await makeTrack(), await makeTrack(), await makeTrack()];
    const trackIds = Array.from({ length: 2500 }, (_, i) => [a.id, b.id, c.id][i % 3]);

    await repo().replaceTracks(playlist.id, trackIds);

    expect(await positions(playlist.id)).toEqual(
      trackIds.map((trackId, position) => ({ position, trackId })),
    );
  });

  it("listTracks returns songs in position order with duplicates", async () => {
    const playlist = await makePlaylist();
    const first = await makeTrack({ song: "First", artists: ["A", "B"] });
    const second = await makeTrack({ song: "Second", artists: ["C"] });
    await makePlaylistTrack(playlist.id, 2, first.id);
    await makePlaylistTrack(playlist.id, 0, first.id);
    await makePlaylistTrack(playlist.id, 1, second.id);
    await makePlaylistTrack((await makePlaylist()).id, 0, second.id);

    expect(await repo().listTracks(playlist.id)).toEqual([
      { song: "First", artists: ["A", "B"] },
      { song: "Second", artists: ["C"] },
      { song: "First", artists: ["A", "B"] },
    ]);
  });

  it("countTracks counts every position of one playlist", async () => {
    const playlist = await makePlaylist();
    const track = await makeTrack();
    await makePlaylistTrack(playlist.id, 0, track.id);
    await makePlaylistTrack(playlist.id, 1, track.id);
    await makePlaylistTrack((await makePlaylist()).id, 0, track.id);

    expect(await repo().countTracks(playlist.id)).toBe(2);
  });
});

describe("playlist rows", () => {
  it("getMainPlaylistId misses without caching, then memoizes the found id", async () => {
    await makePlaylist();
    expect(await repo().getMainPlaylistId()).toBeNull();

    // A main row with ID 1 would pass even if the cache survived truncation's ID restart.
    const main = await setupMainPlaylist();
    expect(main.id).not.toBe(1);
    expect(await repo().getMainPlaylistId()).toBe(main.id);

    await getTestDb().delete(playlists).where(eq(playlists.id, main.id));
    const replacement = await setupMainPlaylist();
    expect(await repo().getMainPlaylistId()).toBe(main.id);

    clearMainPlaylistIdMemo();
    expect(await repo().getMainPlaylistId()).toBe(replacement.id);
  });

  it("creates, finds and updates a custom playlist", async () => {
    const other = await makePlaylist({ spotifySnapshotId: "untouched" });
    const created = await repo().create("p".repeat(22), "snap-1");

    expect(created).toMatchObject({
      source: "spotify",
      spotifyPlaylistId: "p".repeat(22),
      spotifySnapshotId: "snap-1",
    });
    expect(await repo().getBySpotifyId("p".repeat(22))).toEqual(created);
    expect(await repo().getBySpotifyId("q".repeat(22))).toBeNull();

    await repo().updateSnapshotId(created.id, "snap-2");
    expect(await repo().getBySpotifyId("p".repeat(22))).toMatchObject({
      spotifySnapshotId: "snap-2",
    });
    expect(await repo().getBySpotifyId(other.spotifyPlaylistId!)).toMatchObject({
      spotifySnapshotId: "untouched",
    });
  });

  it("idsBySpotifyId maps stored Spotify playlist IDs and omits unknown ones", async () => {
    await setupMainPlaylist();
    const a = await makePlaylist();
    const b = await makePlaylist();

    expect(
      await repo().idsBySpotifyId([a.spotifyPlaylistId!, "u".repeat(22), b.spotifyPlaylistId!]),
    ).toEqual(
      new Map([
        [a.spotifyPlaylistId!, a.id],
        [b.spotifyPlaylistId!, b.id],
      ]),
    );
    expect(await new PlaylistsRepo({} as DbExecutor).idsBySpotifyId([])).toEqual(new Map());
  });

  it("getMainPlaylistId keeps no ID read inside a transaction that rolled back", async () => {
    const rolledBack = new Error("roll back");
    await expect(
      getTestDb().transaction(async (tx) => {
        await tx.insert(playlists).values({ source: "main" });
        expect(await new PlaylistsRepo(tx).getMainPlaylistId()).not.toBeNull();
        throw rolledBack;
      }),
    ).rejects.toBe(rolledBack);

    expect(await repo().getMainPlaylistId()).toBeNull();
  });

  it("create returns one row to concurrent first loads, keeping a snapshot from one of them", async () => {
    const snapshots = ["snap-a", "snap-b", "snap-c", "snap-d", "snap-e"];

    const created = await Promise.all(snapshots.map((snap) => repo().create("c".repeat(22), snap)));

    expect(new Set(created.map((row) => row.id)).size).toBe(1);
    expect(await countRows(playlists)).toBe(1);
    expect(snapshots).toContain((await repo().getBySpotifyId("c".repeat(22)))!.spotifySnapshotId);
  });

  it("recordReset stores the snapshot at the current time", async () => {
    const playlist = await makePlaylist();
    const before = await dbNow();

    await repo().recordReset(playlist.id, "snap-1");
    const after = await dbNow();

    const rows = await getTestDb()
      .select()
      .from(playlistResets)
      .where(eq(playlistResets.playlistId, playlist.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].spotifySnapshotId).toBe("snap-1");
    expect(rows[0].resetAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(rows[0].resetAt.getTime()).toBeLessThanOrEqual(after.getTime());
  });
});

describe("concurrency", () => {
  it("records one reset when concurrent picks find the playlist exhausted", async () => {
    const playlist = await makePlaylist();
    const track = await makeTrack();
    await makePlaylistTrack(playlist.id, 0, track.id);
    await makeGame({ playlistId: playlist.id, trackId: track.id });

    const picks = await Promise.all(
      Array.from({ length: 8 }, () => repo().pickCandidate(playlist.id, true)),
    );

    expect(picks.every((pick) => pick?.track.id === track.id)).toBe(true);
    expect(picks.filter((pick) => pick?.didReset)).toHaveLength(1);
    expect(await countResets(playlist.id)).toBe(1);
  });

  it("replaceTracks lets concurrent replaces of one playlist all succeed", async () => {
    const playlist = await makePlaylist();
    const trackIds = await Promise.all(
      Array.from({ length: 5 }, async () => (await makeTrack()).id),
    );
    const lists = trackIds.map((_, i) => [...trackIds.slice(i), ...trackIds.slice(0, i)]);

    await Promise.all(lists.map((list) => repo().replaceTracks(playlist.id, list)));

    const final = (await positions(playlist.id)).map((row) => row.trackId);
    expect(lists).toContainEqual(final);
  });

  it("records a reset after a game committed while the pick waited for the lock", async () => {
    const playlist = await makePlaylist();
    const track = await makeTrack();
    await makePlaylistTrack(playlist.id, 0, track.id);
    const holder = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await holder.connect();
    try {
      const [{ pid }] = (await holder.query("SELECT pg_backend_pid() AS pid")).rows;
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM playlists WHERE id = $1 FOR UPDATE", [playlist.id]);

      const pending = repo().pickCandidate(playlist.id, true);
      await waitUntilBlockedBy(pid);
      // Played and committed while the pick waits, with the time a real game insert records.
      await holder.query(
        `INSERT INTO games (playlist_id, game_number, game_date, track_id, preview_url, created_at)
         VALUES ($1, 1, '2025-03-01', $2, 'https://held', clock_timestamp())`,
        [playlist.id, track.id],
      );
      await holder.query("COMMIT");

      // The track was just played, so only a reset that sorts after that game frees it again.
      await expect(pending).resolves.toMatchObject({ track: { id: track.id }, didReset: true });
    } finally {
      await holder.end();
    }
  });
});
