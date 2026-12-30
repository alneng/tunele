import { repos, withTransaction } from "@/db";
import type { GameWithTrack } from "@/db/repos/games.repo";
import type { Playlist } from "@/db/repos/playlists.repo";
import Logger from "@/lib/logger";
import { RedisService } from "@/lib/redis.service";
import CustomGameService from "@/services/custom-game.services";
import { refreshPlaylist } from "@/utils/custom-game.utils";
import {
  EmptyPlaylistException,
  IncompletePlaylistException,
  PlaylistNotFoundException,
} from "@/utils/errors.utils";
import { chooseNewGameTrack } from "@/utils/game-selection.utils";
import { CacheKeys } from "@/utils/redis.utils";
import { fetchPlaylist } from "@/utils/spotify.utils";
import { missingTrackItem, spotifyItem, spotifyPlaylist } from "@test/fixtures/spotify.fixtures";
import type { MockRepos } from "@test/helpers/mockRepos";

jest.mock("@/db", () => jest.requireActual("@test/helpers/mockRepos").mockRepos());
jest.mock("@/lib/redis.service");
jest.mock("@/utils/spotify.utils");
jest.mock("@/utils/game-selection.utils");

const mockRepos = repos as unknown as MockRepos;
const mockWithTransaction = withTransaction as jest.Mock;
const mockRedis = jest.mocked(RedisService);
const mockFetchPlaylist = jest.mocked(fetchPlaylist);
const mockChooseNewGameTrack = jest.mocked(chooseNewGameTrack);

const PLAYLIST_ID = "37i9dQZEVXbLp5XoPON0wI";
const DATE = "2024-01-27";
const SNAPSHOT = "snapshot-1";
const GAME_KEY = CacheKeys.PLAYLIST_GAME_TRACK(PLAYLIST_ID, DATE);
const TRACKLIST_KEY = CacheKeys.PLAYLIST_TRACKLIST(PLAYLIST_ID);
const DAY_SECONDS = 24 * 60 * 60;

const playlist: Playlist = {
  id: 7,
  source: "spotify",
  spotifyPlaylistId: PLAYLIST_ID,
  spotifySnapshotId: SNAPSHOT,
  createdAt: new Date("2024-01-01T00:00:00Z"),
};

const game: GameWithTrack = {
  id: 41,
  gameNumber: 3,
  gameDate: DATE,
  previewUrl: "https://p.scdn.co/mp3-preview/game",
  stats: [0, 0, 0, 0, 0, 0, 0],
  createdAt: new Date("2024-01-27T00:00:00Z"),
  spotifyId: "4cOdK2wGLETKBW3PvgPWqT",
  song: "Never Gonna Give You Up",
  artists: ["Rick Astley"],
  albumCover: "https://i.scdn.co/image/cover",
  spotifyExternalUrl: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
};

const gameTrack = {
  id: 3,
  song: "Never Gonna Give You Up",
  artists: ["Rick Astley"],
  trackPreview: "https://p.scdn.co/mp3-preview/game",
  albumCover: "https://i.scdn.co/image/cover",
  externalUrl: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Logger, "error").mockImplementation(() => {});
  mockRedis.getJSON.mockResolvedValue(null);
  mockRedis.delete.mockResolvedValue(true);
  mockFetchPlaylist.mockResolvedValue(spotifyPlaylist(SNAPSHOT, [spotifyItem("trackA")]));
  mockRepos.playlists.getBySpotifyId.mockResolvedValue(playlist);
  mockRepos.playlists.create.mockResolvedValue(playlist);
  mockRepos.tracks.upsertMany.mockResolvedValue([{ id: 1, spotifyId: "trackA" }]);
  mockRepos.games.getByDate.mockResolvedValue(null);
  mockChooseNewGameTrack.mockResolvedValue(game);
});

describe("getDailySong", () => {
  it("returns the API fields of a cached value with extra fields without touching Spotify or the database", async () => {
    mockRedis.getJSON.mockResolvedValue({
      ...gameTrack,
      removedField: "cached by an earlier release",
    });

    const result = await CustomGameService.getDailySong(PLAYLIST_ID, DATE, false);

    expect(result).toStrictEqual(gameTrack);
    expect(mockRedis.getJSON).toHaveBeenCalledWith(GAME_KEY);
    expect(mockFetchPlaylist).not.toHaveBeenCalled();
    expect(mockRepos.playlists.getBySpotifyId).not.toHaveBeenCalled();
    expect(mockRepos.games.getByDate).not.toHaveBeenCalled();
    expect(mockRedis.setJSON).not.toHaveBeenCalled();
  });

  it("uses the stored playlist when its snapshot matches Spotify's", async () => {
    await CustomGameService.getDailySong(PLAYLIST_ID, DATE, false);

    expect(mockFetchPlaylist.mock.calls).toEqual([[PLAYLIST_ID]]);
    expect(mockWithTransaction).not.toHaveBeenCalled();
    expect(mockRepos.games.getByDate).toHaveBeenCalledWith(playlist.id, DATE);
  });

  it.each([
    { case: "the playlist is unknown", stored: null, refreshFlag: false, snapshot: SNAPSHOT },
    { case: "the refresh flag is set", stored: playlist, refreshFlag: true, snapshot: SNAPSHOT },
    { case: "the snapshot changed", stored: playlist, refreshFlag: false, snapshot: "snapshot-2" },
  ])("refreshes the playlist when $case", async (c) => {
    mockRepos.playlists.getBySpotifyId.mockResolvedValue(c.stored);
    mockFetchPlaylist.mockResolvedValue(spotifyPlaylist(c.snapshot, [spotifyItem("trackA")]));

    await CustomGameService.getDailySong(PLAYLIST_ID, DATE, c.refreshFlag);

    expect(mockFetchPlaylist).toHaveBeenLastCalledWith(PLAYLIST_ID, { fetchAllTracks: true });
    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
    expect(mockRepos.playlists.replaceTracks).toHaveBeenCalledWith(playlist.id, [1]);
    expect(mockRepos.playlists.recordReset).not.toHaveBeenCalled();
    expect(mockChooseNewGameTrack).toHaveBeenCalledWith(playlist.id, DATE);
  });

  it("serves the stored playlist's game when the refresh comes back incomplete", async () => {
    const warn = jest.spyOn(Logger, "warn").mockImplementation(() => {});
    mockFetchPlaylist
      .mockResolvedValueOnce(spotifyPlaylist("snapshot-2", [spotifyItem("trackA")]))
      .mockRejectedValueOnce(new IncompletePlaylistException(100, 150));

    const result = await CustomGameService.getDailySong(PLAYLIST_ID, DATE, false);

    expect(result).toStrictEqual(gameTrack);
    expect(mockChooseNewGameTrack).toHaveBeenCalledWith(playlist.id, DATE);
    expect(mockWithTransaction).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([
      [expect.any(String), { spotifyPlaylistId: PLAYLIST_ID, playlistId: playlist.id }],
    ]);
  });

  it("returns and caches the existing game for the date", async () => {
    mockRepos.games.getByDate.mockResolvedValue(game);

    const result = await CustomGameService.getDailySong(PLAYLIST_ID, DATE, false);

    expect(result).toStrictEqual(gameTrack);
    expect(mockChooseNewGameTrack).not.toHaveBeenCalled();
    expect(mockRedis.setJSON).toHaveBeenCalledWith(GAME_KEY, gameTrack, DAY_SECONDS);
  });

  it("creates and caches a game when the date has none", async () => {
    const result = await CustomGameService.getDailySong(PLAYLIST_ID, DATE, false);

    expect(mockChooseNewGameTrack).toHaveBeenCalledWith(playlist.id, DATE);
    expect(result).toStrictEqual(gameTrack);
    expect(mockRedis.setJSON).toHaveBeenCalledWith(GAME_KEY, gameTrack, DAY_SECONDS);
  });

  it("propagates a selection failure without caching", async () => {
    mockChooseNewGameTrack.mockRejectedValue(new EmptyPlaylistException());

    await expect(CustomGameService.getDailySong(PLAYLIST_ID, DATE, false)).rejects.toBeInstanceOf(
      EmptyPlaylistException,
    );
    expect(mockRedis.setJSON).not.toHaveBeenCalled();
  });
});

describe("refreshPlaylist", () => {
  it("stores playable items in playlist order, keeping duplicates and cleaning Spotify strings", async () => {
    mockFetchPlaylist.mockResolvedValue(
      spotifyPlaylist("snapshot-2", [
        spotifyItem("trackA"),
        spotifyItem("local", { isLocal: true }),
        missingTrackItem(),
        spotifyItem("episode", { type: "episode", previewUrl: null }),
        spotifyItem("nul\u0000Id", {
          song: "So\u0000ng",
          artists: ["Art\u0000ist", "Other"],
          albumCover: null,
        }),
        spotifyItem("trackA"),
      ]),
    );
    mockRepos.tracks.upsertMany.mockResolvedValue([
      { id: 30, spotifyId: "nulId" },
      { id: 10, spotifyId: "trackA" },
      { id: 20, spotifyId: "episode" },
    ]);

    const result = await refreshPlaylist(PLAYLIST_ID, null);

    expect(mockRepos.tracks.upsertMany).toHaveBeenCalledWith([
      {
        spotifyId: "trackA",
        spotifyExternalUrl: "https://open.spotify.com/track/trackA",
        song: "Song trackA",
        artists: ["Artist"],
        albumCover: "https://i.scdn.co/image/trackA",
        previewUrl: "https://p.scdn.co/mp3-preview/trackA",
      },
      {
        spotifyId: "episode",
        spotifyExternalUrl: "https://open.spotify.com/episode/episode",
        song: "Song episode",
        artists: ["Show"],
        albumCover: "https://i.scdn.co/image/episode",
        previewUrl: null,
      },
      {
        spotifyId: "nulId",
        spotifyExternalUrl: "https://open.spotify.com/track/nulId",
        song: "Song",
        artists: ["Artist", "Other"],
        albumCover: "/album-placeholder.svg",
        previewUrl: "https://p.scdn.co/mp3-preview/nulId",
      },
      expect.objectContaining({ spotifyId: "trackA" }),
    ]);
    expect(mockRepos.playlists.create).toHaveBeenCalledWith(PLAYLIST_ID, "snapshot-2");
    expect(mockRepos.playlists.updateSnapshotId).not.toHaveBeenCalled();
    expect(mockRepos.playlists.replaceTracks).toHaveBeenCalledWith(playlist.id, [10, 20, 30, 10]);
    expect(result).toBe(playlist);
  });

  it("updates an existing playlist's snapshot and clears its cached tracklist", async () => {
    mockFetchPlaylist.mockResolvedValue(spotifyPlaylist("snapshot-2", [spotifyItem("trackA")]));

    const result = await refreshPlaylist(PLAYLIST_ID, playlist);

    expect(mockRepos.playlists.updateSnapshotId).toHaveBeenCalledWith(playlist.id, "snapshot-2");
    expect(mockRepos.playlists.create).not.toHaveBeenCalled();
    expect(mockRepos.playlists.recordReset).not.toHaveBeenCalled();
    expect(result).toEqual({ ...playlist, spotifySnapshotId: "snapshot-2" });
    expect(mockRedis.delete).toHaveBeenCalledWith(TRACKLIST_KEY);
  });

  it.each([
    {
      case: "an unknown playlist comes back incomplete",
      existing: null,
      error: new IncompletePlaylistException(100, 150),
    },
    {
      case: "a stored playlist is no longer available",
      existing: playlist,
      error: new PlaylistNotFoundException(),
    },
  ])("fails and stores nothing when $case", async ({ existing, error }) => {
    jest.spyOn(Logger, "warn").mockImplementation(() => {});
    mockFetchPlaylist.mockRejectedValue(error);

    await expect(refreshPlaylist(PLAYLIST_ID, existing)).rejects.toBe(error);

    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  it("still returns the committed playlist when clearing its cached tracklist fails", async () => {
    mockFetchPlaylist.mockResolvedValue(spotifyPlaylist("snapshot-2", [spotifyItem("trackA")]));
    mockRedis.delete.mockRejectedValue(new Error("Redis unavailable"));

    await expect(refreshPlaylist(PLAYLIST_ID, playlist)).resolves.toEqual({
      ...playlist,
      spotifySnapshotId: "snapshot-2",
    });
  });
});

describe("getAllSongs", () => {
  const tracklist = [{ song: "Song", artists: ["Artist"] }];

  it("returns the cached tracklist without querying the database", async () => {
    mockRedis.getJSON.mockResolvedValue(tracklist);

    expect(await CustomGameService.getAllSongs(PLAYLIST_ID)).toEqual(tracklist);
    expect(mockRedis.getJSON).toHaveBeenCalledWith(TRACKLIST_KEY);
    expect(mockRepos.playlists.getBySpotifyId).not.toHaveBeenCalled();
  });

  it("reads and caches the tracklist on a miss", async () => {
    mockRepos.playlists.listTracks.mockResolvedValue(tracklist);

    expect(await CustomGameService.getAllSongs(PLAYLIST_ID)).toEqual(tracklist);
    expect(mockRepos.playlists.listTracks).toHaveBeenCalledWith(playlist.id);
    expect(mockRedis.setJSON).toHaveBeenCalledWith(TRACKLIST_KEY, tracklist, DAY_SECONDS);
  });

  it("returns no tracks for an unknown playlist without caching", async () => {
    mockRepos.playlists.getBySpotifyId.mockResolvedValue(null);

    expect(await CustomGameService.getAllSongs(PLAYLIST_ID)).toEqual([]);
    expect(mockRepos.playlists.listTracks).not.toHaveBeenCalled();
    expect(mockRedis.setJSON).not.toHaveBeenCalled();
  });
});

describe("postStats", () => {
  it("counts the score for the date's game", async () => {
    mockRepos.games.incrementStats.mockResolvedValue(true);

    expect(await CustomGameService.postStats(PLAYLIST_ID, DATE, 4)).toEqual({ success: true });
    expect(mockRepos.games.incrementStats).toHaveBeenCalledWith(playlist.id, DATE, 4);
  });

  it.each([
    { case: "the date has no game", stored: playlist, playlistId: playlist.id },
    { case: "the playlist is unknown", stored: null, playlistId: undefined },
  ])("rejects with a 400 and logs only identifiers when $case", async (c) => {
    mockRepos.playlists.getBySpotifyId.mockResolvedValue(c.stored);
    mockRepos.games.incrementStats.mockResolvedValue(false);

    await expect(CustomGameService.postStats(PLAYLIST_ID, DATE, 4)).rejects.toMatchObject({
      status: 400,
      message: "Failed to post stats",
    });
    expect(Logger.error).toHaveBeenCalledWith("Failed to post stats", {
      spotifyPlaylistId: PLAYLIST_ID,
      playlistId: c.playlistId,
      localDate: DATE,
      score: 4,
    });
  });
});
