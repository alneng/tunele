import { asc, eq } from "drizzle-orm";
import { getPreview } from "spotify-audio-previews";
import { games } from "@/db/schema";
import Logger from "@/lib/logger";
import MainGameService from "@/services/main-game.services";
import { HttpException } from "@/utils/errors.utils";
import { countRows, getTestDb } from "@test/helpers/pg";
import { setupMainPlaylist } from "@test/helpers/setupMainPlaylist";
import { makePlaylistTrack } from "@test/factories/playlists";
import { makeTrack } from "@test/factories/tracks";

jest.mock("spotify-audio-previews", () => ({
  ...jest.requireActual("spotify-audio-previews"),
  getPreview: jest.fn(),
}));

jest.mock("@/lib/redis.service", () => ({
  RedisService: {
    getJSON: jest.fn().mockResolvedValue(null),
    setJSON: jest.fn().mockResolvedValue(undefined),
  },
}));

const mockGetPreview = getPreview as unknown as jest.Mock<Promise<string | null>, [string]>;

const DATE = "2025-05-01";
const NEXT_DATE = "2025-05-02";

async function seedMainPlaylist(trackCount: number) {
  const { id: mainId } = await setupMainPlaylist();
  const seeded = [];
  for (let position = 0; position < trackCount; position++) {
    const track = await makeTrack();
    await makePlaylistTrack(mainId, position, track.id);
    seeded.push(track);
  }
  return { mainId, tracks: seeded };
}

function mainGames(mainId: number) {
  return getTestDb()
    .select()
    .from(games)
    .where(eq(games.playlistId, mainId))
    .orderBy(asc(games.gameNumber));
}

describe("MainGameService against Postgres", () => {
  beforeEach(() => {
    mockGetPreview.mockReset();
    jest.spyOn(Logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("getDailySong creates one game per date and numbers them in order", async () => {
    const { mainId, tracks } = await seedMainPlaylist(2);

    const first = await MainGameService.getDailySong(DATE);
    const [created] = await mainGames(mainId);
    const track = tracks.find((t) => t.id === created.trackId)!;
    expect(first).toStrictEqual({
      song: track.song,
      artists: track.artists,
      id: 1,
      trackPreview: created.previewUrl,
      albumCover: track.albumCover,
      externalUrl: track.spotifyExternalUrl,
    });

    await expect(MainGameService.getDailySong(DATE)).resolves.toStrictEqual(first);
    expect(await countRows(games)).toBe(1);

    const second = await MainGameService.getDailySong(NEXT_DATE);
    expect(second.id).toBe(2);
    expect((await mainGames(mainId)).map((g) => [g.gameNumber, g.gameDate])).toEqual([
      [1, DATE],
      [2, NEXT_DATE],
    ]);
    expect(mockGetPreview).not.toHaveBeenCalled();
  });

  test("postStats counts the score in its slot and rejects a date without a game", async () => {
    const { mainId } = await seedMainPlaylist(1);
    await MainGameService.getDailySong(DATE);

    await expect(MainGameService.postStats(DATE, 3)).resolves.toEqual({ success: true });
    await expect(MainGameService.postStats(DATE, 3)).resolves.toEqual({ success: true });
    await expect(MainGameService.postStats(DATE, 0)).resolves.toEqual({ success: true });
    const [game] = await mainGames(mainId);
    expect(game.stats).toEqual([1, 0, 0, 2, 0, 0, 0]);

    await expect(MainGameService.postStats(NEXT_DATE, 3)).rejects.toThrow(
      new HttpException(400, "Failed to post stats"),
    );
  });

  test("getAllSongs lists the main playlist in position order, keeping duplicates", async () => {
    const { id: mainId } = await setupMainPlaylist();
    const a = await makeTrack({ song: "A", artists: ["One"] });
    const b = await makeTrack({ song: "B", artists: ["Two", "Three"] });
    for (const [position, track] of [b, a, b].entries()) {
      await makePlaylistTrack(mainId, position, track.id);
    }

    await expect(MainGameService.getAllSongs()).resolves.toEqual([
      { song: "B", artists: ["Two", "Three"] },
      { song: "A", artists: ["One"] },
      { song: "B", artists: ["Two", "Three"] },
    ]);
  });
});
