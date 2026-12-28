import type { Server } from "http";
import type { AddressInfo } from "net";
import express from "express";
import { Settings } from "luxon";
import { repos } from "@/db";
import customGameRouter from "@/routes/custom-game.routes";
import mainGameRouter from "@/routes/main-game.routes";
import { errorHandler } from "@/utils/errors.utils";
import type { MockRepos } from "@test/helpers/mockRepos";

jest.mock("@/db", () => jest.requireActual("@test/helpers/mockRepos").mockRepos());
jest.mock("@/lib/redis.service");

const mockRepos = repos as unknown as MockRepos;

const PLAYLIST_ID = 7;
const SPOTIFY_ID = "3j36uXhFQxqCVUIeiampjP";
const ROUTES = ["/stats", `/playlist/${SPOTIFY_ID}/stats`];

const { now, defaultZone } = Settings;
let server: Server;

function post(path: string, body: object) {
  const { port } = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeAll((done) => {
  // Production runs in UTC; a developer's own zone could hide a wrong date.
  Settings.defaultZone = "UTC";
  Settings.now = () => Date.parse("2026-12-24T03:06:52Z");

  const app = express();
  app.use(express.json());
  app.use("/", mainGameRouter);
  app.use("/playlist", customGameRouter);
  app.use(errorHandler);
  server = app.listen(0, "127.0.0.1", done);
});

afterAll((done) => {
  Settings.now = now;
  Settings.defaultZone = defaultZone;
  server.close(done);
});

beforeEach(() => {
  jest.clearAllMocks();
  mockRepos.playlists.getMainPlaylistId.mockResolvedValue(PLAYLIST_ID);
  mockRepos.playlists.getBySpotifyId.mockResolvedValue({
    id: PLAYLIST_ID,
    source: "spotify",
    spotifyPlaylistId: SPOTIFY_ID,
    spotifySnapshotId: "snapshot",
    createdAt: new Date("2026-12-17T04:20:13Z"),
  });
  mockRepos.games.incrementStats.mockResolvedValue(true);
});

describe.each(ROUTES)("POST %s", (path) => {
  test.each([
    { timeZone: "America/Los_Angeles", date: "2026-12-23" },
    { timeZone: "Europe/London", date: "2026-12-24" },
  ])("counts a finish in $timeZone on $date", async ({ timeZone, date }) => {
    const response = await post(path, { score: 1, timeZone });

    expect(response.status).toBe(200);
    expect(mockRepos.games.incrementStats).toHaveBeenCalledWith(PLAYLIST_ID, date, 1);
  });

  test("rejects a time zone that is not in the body", async () => {
    const response = await post(`${path}?timeZone=America/Los_Angeles`, { score: 1 });

    expect(response.status).toBe(400);
    expect(mockRepos.games.incrementStats).not.toHaveBeenCalled();
  });
});
