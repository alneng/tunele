import { asc, eq, inArray } from "drizzle-orm";
import pg from "pg";
import { OperatorError } from "../../scripts/lib/cli";
import { databaseTarget } from "../../scripts/lib/direct-db";
import { runLoad, runReset } from "../../scripts/main-playlist/cli";
import { loadMainPlaylist, resetMainPlaylist } from "../../scripts/main-playlist/main-playlist";
import { eligiblePositionsQuery, PlaylistsRepo } from "@/db/repos/playlists.repo";
import { gamePlays, games, playlistResets, playlists, playlistTracks, tracks } from "@/db/schema";
import type { PlaylistTrackObject, SpotifyPlaylistObject } from "@/types";
import { countRows, getTestDb, waitUntilBlockedBy } from "@test/helpers/pg";
import { setupMainPlaylist } from "@test/helpers/setupMainPlaylist";
import { makeGame, makeGamePlay } from "@test/factories/games";
import { makePlaylistReset, makePlaylistTrack } from "@test/factories/playlists";
import { makeTrack } from "@test/factories/tracks";
import { makeUser } from "@test/factories/users";
import { missingTrackItem, spotifyItem, spotifyPlaylist } from "@test/fixtures/spotify.fixtures";

const SPOTIFY_PLAYLIST_ID = "37i9dQZF1DXcBWIGoYBM5M";

function fakeSpotify(items: PlaylistTrackObject[]) {
  return jest.fn(async () => spotifyPlaylist("snapshot", items));
}

function load(items: PlaylistTrackObject[]) {
  return loadMainPlaylist(getTestDb(), SPOTIFY_PLAYLIST_ID, fakeSpotify(items));
}

async function mainRows() {
  return getTestDb().select().from(playlists).where(eq(playlists.source, "main"));
}

/** The Spotify ID at each position of the playlist, in position order. */
async function positionSpotifyIds(playlistId: number) {
  const rows = await getTestDb()
    .select({ spotifyId: tracks.spotifyId })
    .from(playlistTracks)
    .innerJoin(tracks, eq(tracks.id, playlistTracks.trackId))
    .where(eq(playlistTracks.playlistId, playlistId))
    .orderBy(asc(playlistTracks.position));
  return rows.map((row) => row.spotifyId);
}

async function resets(playlistId: number) {
  return getTestDb()
    .select()
    .from(playlistResets)
    .where(eq(playlistResets.playlistId, playlistId))
    .orderBy(asc(playlistResets.resetAt));
}

describe("loadMainPlaylist", () => {
  it("creates the main playlist, its tracks and positions, and one reset in an empty database", async () => {
    const fetchPlaylist = fakeSpotify([
      spotifyItem("trackA"),
      spotifyItem("noPreview", { previewUrl: null }),
      spotifyItem("local", { isLocal: true }),
      missingTrackItem(),
      spotifyItem("trackA"),
      spotifyItem("episode", { type: "episode" }),
    ]);

    const summary = await loadMainPlaylist(getTestDb(), SPOTIFY_PLAYLIST_ID, fetchPlaylist);

    expect(fetchPlaylist).toHaveBeenCalledWith(SPOTIFY_PLAYLIST_ID);
    const [main, ...others] = await mainRows();
    expect(others).toHaveLength(0);
    expect(main).toMatchObject({ spotifyPlaylistId: null, spotifySnapshotId: null });
    expect(await positionSpotifyIds(main.id)).toStrictEqual([
      "trackA",
      "noPreview",
      "trackA",
      "episode",
    ]);
    expect(await countRows(tracks)).toBe(3);
    const [reset, ...moreResets] = await resets(main.id);
    expect(moreResets).toHaveLength(0);
    expect(reset.spotifySnapshotId).toBeNull();
    expect(summary).toStrictEqual({
      playlistId: main.id,
      tracks: 3,
      positions: 4,
      withoutPreview: 1,
      resetAt: reset.resetAt,
    });
  });

  it("makes only the new list's tracks eligible after games were played from the old one", async () => {
    const main = await setupMainPlaylist();
    const kept = await makeTrack({ spotifyId: "keptTrack" });
    const dropped = await makeTrack({ spotifyId: "droppedTrack" });
    const unplayed = await makeTrack({ spotifyId: "unplayedOld" });
    for (const [position, track] of [kept, dropped, unplayed].entries()) {
      await makePlaylistTrack(main.id, position, track.id);
    }
    await makePlaylistReset(main.id, { resetAt: new Date("2024-01-01T00:00:00Z") });
    await makeGame({ playlistId: main.id, trackId: kept.id });
    await makeGame({ playlistId: main.id, trackId: dropped.id });
    expect(await eligiblePositionsQuery(getTestDb(), main.id)).toStrictEqual([
      { position: 2, trackId: unplayed.id },
    ]);

    await load([spotifyItem("newA"), spotifyItem("keptTrack"), spotifyItem("newB")]);

    const newPositions = await getTestDb()
      .select({ position: playlistTracks.position, trackId: playlistTracks.trackId })
      .from(playlistTracks)
      .where(eq(playlistTracks.playlistId, main.id))
      .orderBy(asc(playlistTracks.position));
    const eligible = await eligiblePositionsQuery(getTestDb(), main.id);
    expect(eligible.sort((a, b) => a.position - b.position)).toStrictEqual(newPositions);

    const repo = new PlaylistsRepo(getTestDb());
    const drawn = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const pick = await repo.pickCandidate(main.id, true);
      expect(pick?.didReset).toBe(false);
      drawn.add(pick!.track.spotifyId);
    }
    expect(["newA", "keptTrack", "newB"]).toEqual(expect.arrayContaining([...drawn]));
  });

  it("replaces positions on a second load, records a second reset and keeps game history", async () => {
    const first = await load([spotifyItem("trackA"), spotifyItem("trackB")]);
    const [trackA] = await getTestDb().select().from(tracks).where(eq(tracks.spotifyId, "trackA"));
    const game = await makeGame({ playlistId: first.playlistId, trackId: trackA.id });
    const user = await makeUser();
    await makeGamePlay({ userSub: user.googleSub, gameId: game.id });

    const second = await load([
      spotifyItem("trackC"),
      spotifyItem("trackA"),
      spotifyItem("trackC"),
    ]);

    expect(second.playlistId).toBe(first.playlistId);
    expect(await mainRows()).toHaveLength(1);
    expect(await positionSpotifyIds(first.playlistId)).toStrictEqual([
      "trackC",
      "trackA",
      "trackC",
    ]);
    expect(second).toMatchObject({ tracks: 2, positions: 3 });
    const recorded = await resets(first.playlistId);
    expect(recorded.map((reset) => reset.resetAt)).toStrictEqual([first.resetAt, second.resetAt]);
    expect(await getTestDb().select().from(games)).toStrictEqual([game]);
    expect(await countRows(gamePlays)).toBe(1);
    expect(await countRows(tracks, inArray(tracks.spotifyId, ["trackA", "trackB", "trackC"]))).toBe(
      3,
    );
  });

  it("uses a main playlist another session creates while the load is inserting one", async () => {
    const holder = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await holder.connect();
    try {
      const [{ pid }] = (await holder.query("SELECT pg_backend_pid() AS pid")).rows;
      await holder.query("BEGIN");
      const [{ id }] = (
        await holder.query("INSERT INTO playlists (source) VALUES ('main') RETURNING id")
      ).rows;

      const pending = load([spotifyItem("trackA")]);
      await waitUntilBlockedBy(pid);
      await holder.query("COMMIT");

      await expect(pending).resolves.toMatchObject({ playlistId: Number(id), positions: 1 });
    } finally {
      await holder.end();
    }
    expect(await mainRows()).toHaveLength(1);
  });

  it.each([
    {
      case: "has no playable tracks",
      response: spotifyPlaylist("snapshot", [
        spotifyItem("local", { isLocal: true }),
        missingTrackItem(),
      ]),
      message: "has no playable tracks",
    },
    {
      case: "came back with fewer items than its total",
      response: {
        ...spotifyPlaylist("snapshot", [spotifyItem("trackX")]),
        tracks: { items: [spotifyItem("trackX")], next: null, total: 2 },
      } as unknown as SpotifyPlaylistObject,
      message: "Spotify returned 1 of 2 items",
    },
  ])("writes nothing when the Spotify playlist $case", async ({ response, message }) => {
    const main = await setupMainPlaylist();
    const track = await makeTrack({ spotifyId: "existing" });
    await makePlaylistTrack(main.id, 0, track.id);
    await makePlaylistReset(main.id);

    const error = await loadMainPlaylist(
      getTestDb(),
      SPOTIFY_PLAYLIST_ID,
      async () => response,
    ).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(OperatorError);
    expect((error as Error).message).toContain(message);

    expect(await positionSpotifyIds(main.id)).toStrictEqual(["existing"]);
    expect(await countRows(tracks)).toBe(1);
    expect(await countRows(playlistResets)).toBe(1);
    expect(await countRows(playlists)).toBe(1);
  });
});

describe("resetMainPlaylist", () => {
  it("records one reset and returns the time the database stored", async () => {
    const main = await setupMainPlaylist();

    const result = await resetMainPlaylist(getTestDb());

    const [reset, ...others] = await resets(main.id);
    expect(others).toHaveLength(0);
    expect(reset.spotifySnapshotId).toBeNull();
    expect(result).toStrictEqual({ playlistId: main.id, resetAt: reset.resetAt });
  });

  it("refuses when there is no main playlist, writing nothing", async () => {
    await expect(resetMainPlaylist(getTestDb())).rejects.toBeInstanceOf(OperatorError);

    expect(await countRows(playlists)).toBe(0);
    expect(await countRows(playlistResets)).toBe(0);
  });
});

describe("main playlist CLI", () => {
  const original = process.env.DATABASE_DIRECT_URL;
  afterEach(() => {
    if (original === undefined) delete process.env.DATABASE_DIRECT_URL;
    else process.env.DATABASE_DIRECT_URL = original;
    jest.restoreAllMocks();
  });

  it("loads and resets through the direct connection, printing the target and stale cache key", async () => {
    getTestDb();
    const url = process.env.TEST_DATABASE_URL!;
    const { host, database } = databaseTarget(url);
    process.env.DATABASE_DIRECT_URL = url;
    const logs = jest.spyOn(console, "log").mockImplementation(() => {});
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});

    expect(await runReset(["--confirm", host])).toBe(1);
    expect(errors.mock.calls.flat().join("\n")).toContain("There is no main playlist");

    const loadCode = await runLoad(
      [SPOTIFY_PLAYLIST_ID, "--confirm", host],
      fakeSpotify([spotifyItem("trackA"), spotifyItem("trackB", { previewUrl: null })]),
    );
    expect(loadCode).toBe(0);
    expect(await runReset(["--confirm", host])).toBe(0);

    const printed = logs.mock.calls.flat().join("\n");
    expect(printed).toContain(`Target: ${host}/${database}`);
    expect(printed).toMatch(/Tracks: 2\n {2}Positions: 2\n {2}Tracks without a preview: 1/);
    expect(printed).toContain(
      "Delete these cache keys so players see the new list:\n  cache:main:tracklist",
    );
    expect(printed).toContain("Recorded a reset on the main playlist");
    expect(printed).not.toContain(url);
    const [main] = await mainRows();
    expect(await resets(main.id)).toHaveLength(2);
  });
});
