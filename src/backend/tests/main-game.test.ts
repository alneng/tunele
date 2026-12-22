import MainGameService from "@/services/main-game.services";
import { repos } from "@/db";
import type { GameWithTrack } from "@/db/repos/games.repo";
import { RedisService } from "@/lib/redis.service";
import { EmptyPlaylistException, HttpException } from "@/utils/errors.utils";
import { chooseNewGameTrack } from "@/utils/game-selection.utils";
import { resetAllMainGameTracks } from "@/utils/main-game.utils";
import type { MockRepos } from "@test/helpers/mockRepos";

jest.mock("@/db", () => jest.requireActual("@test/helpers/mockRepos").mockRepos());
jest.mock("@/lib/redis.service");
jest.mock("@/utils/game-selection.utils");

const mockRepos = repos as unknown as MockRepos;
const mockChoose = chooseNewGameTrack as jest.MockedFunction<typeof chooseNewGameTrack>;
const getJSON = RedisService.getJSON as jest.Mock;
const setJSON = RedisService.setJSON as jest.Mock;

const MAIN_ID = 7;
const DATE = "2024-01-27";
const DAY_SECONDS = 24 * 60 * 60;

const game: GameWithTrack = {
  id: 501,
  gameNumber: 12,
  gameDate: DATE,
  previewUrl: "https://p.scdn.co/mp3-preview/game",
  stats: [0, 0, 0, 0, 0, 0, 0],
  createdAt: new Date("2024-01-27T00:00:01Z"),
  spotifyId: "4PTG3Z6ehGkBFwjybzWkR8",
  song: "Never Gonna Give You Up",
  artists: ["Rick Astley"],
  albumCover: "https://i.scdn.co/image/cover",
  spotifyExternalUrl: "https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8",
};

const apiTrack = {
  song: game.song,
  artists: game.artists,
  id: game.gameNumber,
  trackPreview: game.previewUrl,
  albumCover: game.albumCover,
  externalUrl: game.spotifyExternalUrl,
};

const tracklist = [
  { song: "Never Gonna Give You Up", artists: ["Rick Astley"] },
  { song: "Talk that Talk", artists: ["TWICE"] },
];

describe("MainGameService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getJSON.mockResolvedValue(null);
    mockRepos.playlists.getMainPlaylistId.mockResolvedValue(MAIN_ID);
  });

  describe("getDailySong", () => {
    test("a cached Firestore-shaped track returns the six API fields without the database", async () => {
      getJSON.mockResolvedValue({
        ...apiTrack,
        date: DATE,
        stats: { 0: 0, 1: 2, 2: 0, 3: 0, 4: 0, 5: 0, 6: 1 },
        totalPlays: 3,
        createdAt: "2024-01-27 00:00:01",
        nullPreview: false,
      });

      await expect(MainGameService.getDailySong(DATE)).resolves.toStrictEqual(apiTrack);
      expect(getJSON).toHaveBeenCalledWith(`cache:main:game_track:${DATE}`);
      expect(mockRepos.playlists.getMainPlaylistId).not.toHaveBeenCalled();
      expect(mockRepos.games.getByDate).not.toHaveBeenCalled();
      expect(setJSON).not.toHaveBeenCalled();
    });

    test("an existing game is mapped and its API shape cached for a day", async () => {
      mockRepos.games.getByDate.mockResolvedValue(game);

      await expect(MainGameService.getDailySong(DATE)).resolves.toStrictEqual(apiTrack);
      expect(mockRepos.games.getByDate).toHaveBeenCalledWith(MAIN_ID, DATE);
      expect(mockChoose).not.toHaveBeenCalled();
      expect(setJSON).toHaveBeenCalledWith(`cache:main:game_track:${DATE}`, apiTrack, DAY_SECONDS);
    });

    test("a date without a game chooses a new track and caches it", async () => {
      mockRepos.games.getByDate.mockResolvedValue(null);
      mockChoose.mockResolvedValue(game);

      await expect(MainGameService.getDailySong(DATE)).resolves.toStrictEqual(apiTrack);
      expect(mockChoose).toHaveBeenCalledWith(MAIN_ID, DATE);
      expect(setJSON).toHaveBeenCalledWith(`cache:main:game_track:${DATE}`, apiTrack, DAY_SECONDS);
    });

    test("no main playlist is a 404", async () => {
      mockRepos.playlists.getMainPlaylistId.mockResolvedValue(null);

      await expect(MainGameService.getDailySong(DATE)).rejects.toMatchObject({
        status: 404,
        message: "Could not find a game snapshot",
      });
      expect(mockRepos.games.getByDate).not.toHaveBeenCalled();
      expect(setJSON).not.toHaveBeenCalled();
    });

    test.each([
      { status: 400, error: new EmptyPlaylistException() },
      { status: 500, error: new HttpException(500, "Failed to choose new game track") },
    ])("a $status from choosing a track propagates unchanged", async ({ error }) => {
      mockRepos.games.getByDate.mockResolvedValue(null);
      mockChoose.mockRejectedValue(error);

      await expect(MainGameService.getDailySong(DATE)).rejects.toBe(error);
      expect(setJSON).not.toHaveBeenCalled();
    });
  });

  describe("getAllSongs", () => {
    test("a cached tracklist skips the database", async () => {
      getJSON.mockResolvedValue(tracklist);

      await expect(MainGameService.getAllSongs()).resolves.toEqual(tracklist);
      expect(getJSON).toHaveBeenCalledWith("cache:main:tracklist");
      expect(mockRepos.playlists.getMainPlaylistId).not.toHaveBeenCalled();
      expect(mockRepos.playlists.listTracks).not.toHaveBeenCalled();
    });

    test("a cache miss lists the main playlist and caches it for a day", async () => {
      mockRepos.playlists.listTracks.mockResolvedValue(tracklist);

      await expect(MainGameService.getAllSongs()).resolves.toEqual(tracklist);
      expect(mockRepos.playlists.listTracks).toHaveBeenCalledWith(MAIN_ID);
      expect(setJSON).toHaveBeenCalledWith("cache:main:tracklist", tracklist, DAY_SECONDS);
    });

    test("no main playlist returns an empty list without caching it", async () => {
      mockRepos.playlists.getMainPlaylistId.mockResolvedValue(null);

      await expect(MainGameService.getAllSongs()).resolves.toEqual([]);
      expect(mockRepos.playlists.listTracks).not.toHaveBeenCalled();
      expect(setJSON).not.toHaveBeenCalled();
    });
  });

  describe("postStats", () => {
    test("counts the score against the main playlist's game for the date", async () => {
      mockRepos.games.incrementStats.mockResolvedValue(true);

      await expect(MainGameService.postStats(DATE, 4)).resolves.toEqual({ success: true });
      expect(mockRepos.games.incrementStats).toHaveBeenCalledWith(MAIN_ID, DATE, 4);
    });

    test.each([
      {
        case: "no game on the date",
        arrange: () => mockRepos.games.incrementStats.mockResolvedValue(false),
      },
      {
        case: "no main playlist",
        arrange: () => mockRepos.playlists.getMainPlaylistId.mockResolvedValue(null),
      },
    ])("$case is a 400", async ({ arrange }) => {
      arrange();

      await expect(MainGameService.postStats(DATE, 4)).rejects.toMatchObject({
        status: 400,
        message: "Failed to post stats",
      });
    });
  });
});

describe("resetAllMainGameTracks", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("records a reset of the main playlist with no snapshot", async () => {
    mockRepos.playlists.getMainPlaylistId.mockResolvedValue(MAIN_ID);

    await resetAllMainGameTracks();

    expect(mockRepos.playlists.recordReset).toHaveBeenCalledWith(MAIN_ID, null);
  });

  test("does nothing without a main playlist", async () => {
    mockRepos.playlists.getMainPlaylistId.mockResolvedValue(null);

    await resetAllMainGameTracks();

    expect(mockRepos.playlists.recordReset).not.toHaveBeenCalled();
  });
});
