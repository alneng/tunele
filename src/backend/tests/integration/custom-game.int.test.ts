import { asc, eq } from "drizzle-orm";
import { getPreview } from "spotify-audio-previews";
import { repos } from "@/db";
import { games, playlistResets, playlists, playlistTracks } from "@/db/schema";
import Logger from "@/lib/logger";
import { RedisService } from "@/lib/redis.service";
import CustomGameService from "@/services/custom-game.services";
import { EmptyPlaylistException, HttpException } from "@/utils/errors.utils";
import { CacheKeys } from "@/utils/redis.utils";
import { fetchPlaylist } from "@/utils/spotify.utils";
import { getTestDb } from "@test/helpers/pg";
import { makeGame } from "@test/factories/games";
import { makePlaylist, makePlaylistReset, makePlaylistTrack } from "@test/factories/playlists";
import { makeTrack } from "@test/factories/tracks";
import { spotifyItem, spotifyPlaylist } from "@test/fixtures/spotify.fixtures";

jest.mock("@/lib/redis.service");
jest.mock("@/utils/spotify.utils");
jest.mock("spotify-audio-previews", () => ({
  ...jest.requireActual("spotify-audio-previews"),
  getPreview: jest.fn(),
}));

const mockFetchPlaylist = jest.mocked(fetchPlaylist);
const mockGetPreview = getPreview as unknown as jest.Mock<Promise<string | null>, [string]>;
const mockRedis = jest.mocked(RedisService);

const PLAYLIST_ID = "37i9dQZEVXbLp5XoPON0wI";

function serveSpotify(snapshotId: string, spotifyIds: string[]) {
  mockFetchPlaylist.mockResolvedValue(
    spotifyPlaylist(
      snapshotId,
      spotifyIds.map((id) => spotifyItem(id)),
    ),
  );
}

async function storedPlaylist() {
  const [row] = await getTestDb()
    .select()
    .from(playlists)
    .where(eq(playlists.spotifyPlaylistId, PLAYLIST_ID));
  return row;
}

function gamesOf(playlistId: number) {
  return getTestDb()
    .select()
    .from(games)
    .where(eq(games.playlistId, playlistId))
    .orderBy(asc(games.gameNumber));
}

function resetsOf(playlistId: number) {
  return getTestDb().select().from(playlistResets).where(eq(playlistResets.playlistId, playlistId));
}

async function trackOrder(playlistId: number) {
  const rows = await repos.playlists.listTracks(playlistId);
  return rows.map((row) => row.song);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetPreview.mockResolvedValue(null);
  jest.spyOn(Logger, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

it("creates the playlist, its tracks and game 1 on the first request", async () => {
  serveSpotify("snap-1", ["trackA", "trackA"]);

  const result = await CustomGameService.getDailySong(PLAYLIST_ID, "2025-05-01", false);

  const playlist = await storedPlaylist();
  expect(playlist).toMatchObject({ source: "spotify", spotifySnapshotId: "snap-1" });
  expect(await trackOrder(playlist.id)).toEqual(["Song trackA", "Song trackA"]);
  expect(await gamesOf(playlist.id)).toEqual([
    expect.objectContaining({ gameNumber: 1, gameDate: "2025-05-01" }),
  ]);
  expect(result).toEqual({
    id: 1,
    song: "Song trackA",
    artists: ["Artist"],
    trackPreview: "https://p.scdn.co/mp3-preview/trackA",
    albumCover: "https://i.scdn.co/image/trackA",
    externalUrl: "https://open.spotify.com/track/trackA",
  });
});

describe("a playlist with history", () => {
  // trackA and trackB are both played since the latest reset; Spotify now lists trackB and trackC.
  let playlistId: number;

  beforeEach(async () => {
    const playlist = await makePlaylist({
      spotifyPlaylistId: PLAYLIST_ID,
      spotifySnapshotId: "snap-1",
    });
    playlistId = playlist.id;
    const trackA = await makeTrack({ spotifyId: "trackA" });
    const trackB = await makeTrack({ spotifyId: "trackB" });
    await makePlaylistTrack(playlistId, 0, trackA.id);
    await makePlaylistTrack(playlistId, 1, trackB.id);
    await makePlaylistReset(playlistId, { resetAt: new Date("2024-01-01T00:00:00Z") });
    await makeGame({ playlistId, trackId: trackA.id }, { gameNumber: 1, gameDate: "2025-05-01" });
    await makeGame({ playlistId, trackId: trackB.id }, { gameNumber: 2, gameDate: "2025-05-02" });
    serveSpotify("snap-2", ["trackB", "trackC"]);
  });

  it("refreshes without a reset, keeping past games and which tracks were played", async () => {
    const resetsBefore = await resetsOf(playlistId);
    const gamesBefore = await gamesOf(playlistId);

    const result = await CustomGameService.getDailySong(PLAYLIST_ID, "2025-05-03", false);

    expect(await storedPlaylist()).toMatchObject({ id: playlistId, spotifySnapshotId: "snap-2" });
    expect(await trackOrder(playlistId)).toEqual(["Song trackB", "Song trackC"]);
    expect(await resetsOf(playlistId)).toEqual(resetsBefore);
    const gamesAfter = await gamesOf(playlistId);
    expect(gamesAfter.slice(0, 2)).toEqual(gamesBefore);
    // trackB stays played, so the only eligible track is the one the refresh added.
    expect(gamesAfter[2]).toMatchObject({ gameNumber: 3, gameDate: "2025-05-03" });
    expect(result).toMatchObject({ id: 3, song: "Song trackC" });
  });

  it("still returns a removed track's game for its date", async () => {
    const result = await CustomGameService.getDailySong(PLAYLIST_ID, "2025-05-01", false);

    expect(await trackOrder(playlistId)).not.toContain("Song trackA");
    expect(result).toMatchObject({ id: 1, song: "Song trackA" });
    expect(await gamesOf(playlistId)).toHaveLength(2);
  });

  it("clears the cached tracklist only once the refresh is committed", async () => {
    const deletes: { key: string; committedTracks: string[] }[] = [];
    mockRedis.delete.mockImplementation(async (key) => {
      deletes.push({ key, committedTracks: await trackOrder(playlistId) });
      return true;
    });

    await CustomGameService.getDailySong(PLAYLIST_ID, "2025-05-03", false);

    expect(deletes).toEqual([
      {
        key: CacheKeys.PLAYLIST_TRACKLIST(PLAYLIST_ID),
        committedTracks: ["Song trackB", "Song trackC"],
      },
    ]);
  });
});

it("stores an empty Spotify playlist and rejects its game with a 400", async () => {
  serveSpotify("snap-1", []);

  await expect(
    CustomGameService.getDailySong(PLAYLIST_ID, "2025-05-01", false),
  ).rejects.toBeInstanceOf(EmptyPlaylistException);

  const playlist = await storedPlaylist();
  expect(playlist).toMatchObject({ spotifySnapshotId: "snap-1" });
  expect(
    await getTestDb()
      .select()
      .from(playlistTracks)
      .where(eq(playlistTracks.playlistId, playlist.id)),
  ).toEqual([]);
  expect(await gamesOf(playlist.id)).toEqual([]);
});

it("rejects stats for an unknown playlist with a 400", async () => {
  await expect(CustomGameService.postStats(PLAYLIST_ID, "2025-05-01", 3)).rejects.toThrow(
    new HttpException(400, "Failed to post stats"),
  );
});
