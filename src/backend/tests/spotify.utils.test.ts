import axios from "axios";
import { RedisService } from "@/lib/redis.service";
import { spotifyMetrics } from "@/metrics/spotify.metrics";
import {
  HttpException,
  IncompletePlaylistException,
  PlaylistNotFoundException,
} from "@/utils/errors.utils";
import { CacheKeys } from "@/utils/redis.utils";
import { fetchPlaylist } from "@/utils/spotify.utils";
import { missingTrackItem, spotifyItem } from "@test/fixtures/spotify.fixtures";

jest.mock("axios");
jest.mock("@/lib/logger");
jest.mock("@/lib/redis.service");

const mockAxios = axios as unknown as jest.Mock;
const mockRedis = jest.mocked(RedisService);

const PLAYLIST_ID = "37i9dQZEVXbLp5XoPON0wI";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const PLAYLIST_URL = `https://api.spotify.com/v1/playlists/${PLAYLIST_ID}`;
const PAGE_2 = `${PLAYLIST_URL}/tracks?offset=1`;
const PAGE_3 = `${PLAYLIST_URL}/tracks?offset=2`;

const [first, second, third] = ["trackA", "trackB", "trackC"].map((id) => spotifyItem(id));
const playlist = { snapshot_id: "snap-1", tracks: { items: [first], next: PAGE_2, total: 3 } };
const responses: Record<string, unknown> = {
  [TOKEN_URL]: { access_token: "fresh-token", expires_in: 3600 },
  [PLAYLIST_URL]: playlist,
  [PAGE_2]: { items: [second], next: PAGE_3 },
  [PAGE_3]: { items: [third], next: null },
};

function serve(overrides: Record<string, unknown> = {}) {
  const bodies = { ...responses, ...overrides };
  mockAxios.mockImplementation(async ({ url }: { url: string }) => {
    const data = bodies[url];
    if (data instanceof Error) throw data;
    return { data: structuredClone(data) };
  });
}

let recordRequest: jest.SpyInstance;
const recorded = () => recordRequest.mock.calls.map(([endpoint, status]) => [endpoint, status]);

beforeEach(() => {
  jest.clearAllMocks();
  recordRequest = jest.spyOn(spotifyMetrics, "recordRequest");
  mockRedis.getString.mockResolvedValue("cached-token");
  serve();
});

describe("fetchPlaylist", () => {
  it("reads one page by default, with the cached token", async () => {
    const result = await fetchPlaylist(PLAYLIST_ID);

    expect(result.snapshot_id).toBe("snap-1");
    expect(result.tracks.items).toEqual([first]);
    expect(mockAxios.mock.calls).toEqual([
      [
        expect.objectContaining({
          url: PLAYLIST_URL,
          headers: expect.objectContaining({ Authorization: "Bearer cached-token" }),
        }),
      ],
    ]);
    expect(recorded()).toEqual([["playlist", "success"]]);
  });

  it("joins every page in order when asked for all tracks", async () => {
    const result = await fetchPlaylist(PLAYLIST_ID, { fetchAllTracks: true });

    expect(result.tracks).toMatchObject({ items: [first, second, third], total: 3 });
  });

  it.each([
    { name: "a later page fails", page: new Error("socket hang up") },
    { name: "the pages end before the total", page: { items: [], next: null } },
  ])("rejects an incomplete list when $name", async ({ page }) => {
    serve({ [PAGE_3]: page });

    const error = await fetchPlaylist(PLAYLIST_ID, { fetchAllTracks: true }).catch((e) => e);

    expect(error).toBeInstanceOf(IncompletePlaylistException);
    expect(error).toMatchObject({ status: 500, message: expect.stringContaining("2 of 3") });
    expect(recorded().filter(([endpoint]) => endpoint === "playlist")).toEqual([
      ["playlist", "success"],
    ]);
  });

  it("counts removed and local items toward the total", async () => {
    serve({
      [PAGE_2]: { items: [missingTrackItem()], next: PAGE_3 },
      [PAGE_3]: { items: [spotifyItem("local", { isLocal: true })], next: null },
    });

    const result = await fetchPlaylist(PLAYLIST_ID, { fetchAllTracks: true });

    expect(result.tracks.items).toHaveLength(3);
  });

  it("requests a token when none is cached, and caches it for less than its lifetime", async () => {
    mockRedis.getString.mockResolvedValue(null);

    await fetchPlaylist(PLAYLIST_ID);

    expect(mockAxios).toHaveBeenLastCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer fresh-token" }),
      }),
    );
    expect(mockRedis.setString).toHaveBeenCalledWith(
      CacheKeys.SPOTIFY_ACCESS_TOKEN,
      "fresh-token",
      3540,
    );
  });

  it.each([
    { name: "token", url: TOKEN_URL, body: { access_token: "fresh-token" } },
    { name: "playlist", url: PLAYLIST_URL, body: { ...playlist, snapshot_id: undefined } },
  ])("fails with a 500 and one error metric when the $name response is malformed", async (c) => {
    mockRedis.getString.mockResolvedValue(null);
    serve({ [c.url]: c.body });

    const error = await fetchPlaylist(PLAYLIST_ID).catch((e) => e);

    expect(error).toBeInstanceOf(HttpException);
    expect(error.status).toBe(500);
    expect(recorded().filter(([endpoint]) => endpoint === c.name)).toEqual([[c.name, "error"]]);
  });

  it("accepts an unusable item, which matters only once it is stored", async () => {
    serve({ [PLAYLIST_URL]: { ...playlist, tracks: { items: [{ track: {} }], total: 1 } } });

    await expect(fetchPlaylist(PLAYLIST_ID)).resolves.toMatchObject({ snapshot_id: "snap-1" });
  });

  it("reports a playlist that Spotify does not find", async () => {
    jest.mocked(axios.isAxiosError).mockReturnValueOnce(true);
    const notFound = Object.assign(new Error("Request failed"), {
      response: { data: { error: { status: 404 } } },
    });
    serve({ [PLAYLIST_URL]: notFound });

    await expect(fetchPlaylist(PLAYLIST_ID)).rejects.toBeInstanceOf(PlaylistNotFoundException);
  });
});
