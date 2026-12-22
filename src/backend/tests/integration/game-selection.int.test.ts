import { asc, eq } from "drizzle-orm";
import { getPreview, InvalidTrackIdError, SpotifyApiError } from "spotify-audio-previews";
import { repos } from "@/db";
import { games, playlistResets, tracks } from "@/db/schema";
import Logger from "@/lib/logger";
import { EmptyPlaylistException, HttpException } from "@/utils/errors.utils";
import { chooseNewGameTrack, MAX_SCRAPE_ATTEMPTS } from "@/utils/game-selection.utils";
import { countRows, getTestDb } from "@test/helpers/pg";
import { setupMainPlaylist } from "@test/helpers/setupMainPlaylist";
import { makeGame } from "@test/factories/games";
import { makePlaylist, makePlaylistReset, makePlaylistTrack } from "@test/factories/playlists";
import { makeTrack } from "@test/factories/tracks";

jest.mock("spotify-audio-previews", () => ({
  ...jest.requireActual("spotify-audio-previews"),
  getPreview: jest.fn(),
}));

const mockGetPreview = getPreview as unknown as jest.Mock<Promise<string | null>, [string]>;

type NewTrack = Parameters<typeof makeTrack>[0];

const DATE = "2025-05-01";
const SCRAPED = "https://p.scdn.co/mp3-preview/scraped";
const noPreview = { previewUrl: null };
const unavailable = { previewUrl: null, previewUnavailable: true };

async function seedPlaylist(trackOverrides: NewTrack[], playlist?: { id: number }) {
  const playlistId = (playlist ?? (await makePlaylist())).id;
  const seeded = [];
  for (const [position, overrides] of trackOverrides.entries()) {
    const track = await makeTrack(overrides);
    await makePlaylistTrack(playlistId, position, track.id);
    seeded.push(track);
  }
  return { playlistId, tracks: seeded };
}

function gamesOf(playlistId: number) {
  return getTestDb().select().from(games).where(eq(games.playlistId, playlistId));
}

function resetsOf(playlistId: number) {
  return getTestDb()
    .select()
    .from(playlistResets)
    .where(eq(playlistResets.playlistId, playlistId))
    .orderBy(asc(playlistResets.resetAt));
}

async function trackRow(id: number) {
  const [row] = await getTestDb().select().from(tracks).where(eq(tracks.id, id));
  return row;
}

function countUnavailable() {
  return countRows(tracks, eq(tracks.previewUnavailable, true));
}

const scrapedSpotifyIds = () => mockGetPreview.mock.calls.map(([spotifyId]) => spotifyId);

describe("chooseNewGameTrack", () => {
  let logError: jest.SpyInstance;

  beforeEach(() => {
    mockGetPreview.mockReset();
    logError = jest.spyOn(Logger, "error").mockImplementation(() => {});
    jest.spyOn(Logger, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    { kind: "main", make: setupMainPlaylist },
    { kind: "custom", make: makePlaylist },
  ])("creates the $kind playlist's game from a stored preview without scraping", async (c) => {
    const { playlistId, tracks: seeded } = await seedPlaylist([{}], await c.make());
    const [track] = seeded;

    const game = await chooseNewGameTrack(playlistId, DATE);

    expect(mockGetPreview).not.toHaveBeenCalled();
    expect(game).toMatchObject({
      gameNumber: 1,
      gameDate: DATE,
      previewUrl: track.previewUrl,
      spotifyId: track.spotifyId,
    });
    expect(await gamesOf(playlistId)).toEqual([
      expect.objectContaining({
        id: game.id,
        trackId: track.id,
        gameDate: DATE,
        previewUrl: track.previewUrl,
      }),
    ]);
  });

  it("scrapes a missing preview and stores it on the track and the game", async () => {
    const { playlistId, tracks: seeded } = await seedPlaylist([noPreview]);
    const [track] = seeded;
    mockGetPreview.mockResolvedValue(SCRAPED);

    const game = await chooseNewGameTrack(playlistId, DATE);

    expect(scrapedSpotifyIds()).toEqual([track.spotifyId]);
    expect(await trackRow(track.id)).toMatchObject({
      previewUrl: SCRAPED,
      previewUnavailable: false,
    });
    expect(game.previewUrl).toBe(SCRAPED);
    expect(await gamesOf(playlistId)).toEqual([
      expect.objectContaining({ trackId: track.id, previewUrl: SCRAPED }),
    ]);
  });

  it("returns the game a concurrent request already created for the date", async () => {
    const { playlistId } = await seedPlaylist([{}]);
    const existing = await makeGame(
      { playlistId, trackId: (await makeTrack()).id },
      { gameDate: DATE },
    );

    const game = await chooseNewGameTrack(playlistId, DATE);

    expect(game.id).toBe(existing.id);
    expect(await gamesOf(playlistId)).toHaveLength(1);
  });

  it("resets once when every track was played since the latest reset, then creates the game after it", async () => {
    const { playlistId, tracks: seeded } = await seedPlaylist([{}, {}]);
    const earlier = await makePlaylistReset(playlistId, {
      resetAt: new Date("2024-01-01T00:00:00Z"),
    });
    for (const track of seeded) {
      await makeGame({ playlistId, trackId: track.id });
    }

    const game = await chooseNewGameTrack(playlistId, DATE);

    const resets = await resetsOf(playlistId);
    expect(resets).toHaveLength(2);
    expect(resets[0].id).toBe(earlier.id);
    expect(await gamesOf(playlistId)).toHaveLength(3);
    expect(game.gameDate).toBe(DATE);
    expect(game.createdAt.getTime()).toBeGreaterThan(resets[1].resetAt.getTime());
  });

  it.each([
    { case: "no tracks", trackOverrides: [] },
    { case: "only tracks without a preview", trackOverrides: [unavailable, unavailable] },
  ])("rejects a playlist with $case and records no reset or game", async (c) => {
    const { playlistId } = await seedPlaylist(c.trackOverrides);

    await expect(chooseNewGameTrack(playlistId, DATE)).rejects.toBeInstanceOf(
      EmptyPlaylistException,
    );

    expect(mockGetPreview).not.toHaveBeenCalled();
    expect(await resetsOf(playlistId)).toEqual([]);
    expect(await gamesOf(playlistId)).toEqual([]);
  });

  it("gives up after the scrape limit, marking each track it tried", async () => {
    const { playlistId } = await seedPlaylist(
      Array.from({ length: MAX_SCRAPE_ATTEMPTS + 2 }, () => noPreview),
    );
    mockGetPreview.mockResolvedValue(null);

    await expect(chooseNewGameTrack(playlistId, DATE)).rejects.toBeInstanceOf(
      EmptyPlaylistException,
    );

    expect(mockGetPreview).toHaveBeenCalledTimes(MAX_SCRAPE_ATTEMPTS);
    expect(new Set(scrapedSpotifyIds()).size).toBe(MAX_SCRAPE_ATTEMPTS);
    expect(await countUnavailable()).toBe(MAX_SCRAPE_ATTEMPTS);
    expect(await resetsOf(playlistId)).toEqual([]);
    expect(await gamesOf(playlistId)).toEqual([]);
  });

  it.each([
    { case: "no preview", scrape: () => mockGetPreview.mockResolvedValueOnce(null) },
    {
      case: "a 404",
      scrape: () => mockGetPreview.mockRejectedValueOnce(new SpotifyApiError("Not found", 404)),
    },
  ])("marks a track whose scrape finds $case and uses the next candidate", async (c) => {
    const { playlistId, tracks: seeded } = await seedPlaylist([noPreview, noPreview]);
    c.scrape();
    mockGetPreview.mockResolvedValueOnce(SCRAPED);

    const game = await chooseNewGameTrack(playlistId, DATE);

    const [missingId, foundId] = scrapedSpotifyIds();
    const missing = seeded.find((t) => t.spotifyId === missingId)!;
    const found = seeded.find((t) => t.spotifyId === foundId)!;
    expect(found).toBeDefined();
    expect(found.id).not.toBe(missing.id);
    expect(await trackRow(missing.id)).toMatchObject({
      previewUnavailable: true,
      previewUrl: null,
    });
    expect(await trackRow(found.id)).toMatchObject({
      previewUnavailable: false,
      previewUrl: SCRAPED,
    });
    expect(game.spotifyId).toBe(found.spotifyId);
    expect(await gamesOf(playlistId)).toEqual([
      expect.objectContaining({ trackId: found.id, previewUrl: SCRAPED }),
    ]);
  });

  it.each([
    { case: "a 429", error: new SpotifyApiError("Too many requests", 429) },
    { case: "a 503", error: new SpotifyApiError("Unavailable", 503) },
    { case: "a network failure", error: new SpotifyApiError("Failed to retrieve preview") },
    { case: "an unexpected error", error: new Error("boom") },
    { case: "an invalid track ID", error: new InvalidTrackIdError("bad") },
  ])("fails with a 500 and marks nothing when the scrape throws $case", async (c) => {
    const { playlistId, tracks: seeded } = await seedPlaylist([noPreview]);
    mockGetPreview.mockRejectedValue(c.error);

    const failure = chooseNewGameTrack(playlistId, DATE);

    await expect(failure).rejects.toBeInstanceOf(HttpException);
    await expect(failure).rejects.not.toBeInstanceOf(EmptyPlaylistException);
    await expect(failure).rejects.toMatchObject({
      status: 500,
      message: "Failed to choose new game track",
    });
    expect(mockGetPreview).toHaveBeenCalledTimes(1);
    expect(await trackRow(seeded[0].id)).toMatchObject({
      previewUnavailable: false,
      previewUrl: null,
    });
    expect(await gamesOf(playlistId)).toEqual([]);
  });

  it("resets at most once, even when the track the reset frees has no preview", async () => {
    const { playlistId, tracks: seeded } = await seedPlaylist([noPreview]);
    await makeGame({ playlistId, trackId: seeded[0].id });
    mockGetPreview.mockResolvedValue(null);
    const pick = jest.spyOn(repos.playlists, "pickCandidate");

    await expect(chooseNewGameTrack(playlistId, DATE)).rejects.toBeInstanceOf(
      EmptyPlaylistException,
    );

    // A second reset here would roll back for lack of candidates, so only the follow-up pick's
    // argument shows whether one was allowed; it matters when another request plays a track
    // between the picks.
    expect(pick.mock.calls).toEqual([
      [playlistId, true],
      [playlistId, false],
    ]);
    expect(mockGetPreview).toHaveBeenCalledTimes(1);
    expect(await trackRow(seeded[0].id)).toMatchObject({ previewUnavailable: true });
    expect(await resetsOf(playlistId)).toHaveLength(1);
    expect(await gamesOf(playlistId)).toHaveLength(1);
  });

  it("turns a database error into a 500 and logs its code, not its message", async () => {
    const { playlistId } = await seedPlaylist([{}]);

    await expect(chooseNewGameTrack(playlistId, "2025-02-30")).rejects.toMatchObject({
      status: 500,
      message: "Failed to choose new game track",
    });

    expect(logError).toHaveBeenCalledTimes(1);
    const [, meta] = logError.mock.calls[0];
    expect(meta).toEqual({
      playlistId,
      date: "2025-02-30",
      errorName: "DrizzleQueryError",
      errorCode: expect.stringMatching(/^22/),
    });
  });
});
