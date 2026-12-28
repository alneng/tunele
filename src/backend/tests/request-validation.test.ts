import type { Server } from "http";
import type { AddressInfo } from "net";
import cookieParser from "cookie-parser";
import express from "express";
import { Settings } from "luxon";
import apiRouter from "@/api";
import Logger from "@/lib/logger";
import { SessionService } from "@/lib/session.service";
import AuthService from "@/services/auth.services";
import CustomGameService from "@/services/custom-game.services";
import MainGameService from "@/services/main-game.services";
import UserService from "@/services/user.services";
import { errorHandler } from "@/utils/errors.utils";
import { createMockSession } from "@test/fixtures/session.fixtures";

jest.mock("@/db", () => jest.requireActual("@test/helpers/mockRepos").mockRepos());
jest.mock("@/lib/redis.service");
jest.mock("@/lib/session.service");
jest.mock("@/lib/logger");
jest.mock("@/services/auth.services");
jest.mock("@/services/custom-game.services");
jest.mock("@/services/main-game.services");
jest.mock("@/services/user.services");

const SPOTIFY_ID = "3j36uXhFQxqCVUIeiampjP";
const USER_ID = "123456789012345678901";
const LA = "America/Los_Angeles";
const LA_DATE = "2026-12-23";
const LONDON = "Europe/London";
const LONDON_DATE = "2026-12-24";
const SIGNED_IN = { Cookie: "session=test-session" };

const services = {
  initiateOIDC: jest.mocked(AuthService.initiateOIDCFlow),
  authenticate: jest.mocked(AuthService.authenticateWithCode),
  mainSong: jest.mocked(MainGameService.getDailySong),
  mainStats: jest.mocked(MainGameService.postStats),
  customSong: jest.mocked(CustomGameService.getDailySong),
  customTracks: jest.mocked(CustomGameService.getAllSongs),
  customStats: jest.mocked(CustomGameService.postStats),
  getUser: jest.mocked(UserService.getUserData),
  updateUser: jest.mocked(UserService.updateUserData),
};

const { now, defaultZone } = Settings;
let server: Server;

async function request(path: string, body?: unknown, headers: Record<string, string> = {}) {
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    headers: { "Content-Type": "application/json", ...headers },
    ...(body !== undefined && {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  });
  const text = await response.text();
  return { status: response.status, text, json: JSON.parse(text) };
}

function expectNoServiceCalled() {
  for (const service of Object.values(services)) expect(service).not.toHaveBeenCalled();
}

beforeAll((done) => {
  // Production runs in UTC; a developer's own zone could hide a wrong date.
  Settings.defaultZone = "UTC";
  Settings.now = () => Date.parse("2026-12-24T03:06:52Z");

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api", apiRouter);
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
  jest.mocked(SessionService.getSession).mockResolvedValue(createMockSession({ userId: USER_ID }));
  jest.mocked(SessionService.updateLastAccessed).mockResolvedValue(undefined);
  services.authenticate.mockResolvedValue({ sessionId: "new-session", expiresIn: 3600 });
  services.mainSong.mockResolvedValue({} as never);
  services.mainStats.mockResolvedValue({ success: true });
  services.customSong.mockResolvedValue({} as never);
  services.customTracks.mockResolvedValue([]);
  services.customStats.mockResolvedValue({ success: true });
  services.getUser.mockResolvedValue({ status: 200, message: { main: [], custom: {} } });
  services.updateUser.mockResolvedValue({ status: 201, message: { main: [], custom: {} } });
});

const callback = { code: "code", state: "state", nonce: "nonce", code_verifier: "verifier" };
const syncBody = { main: [], custom: {} };
const metadata = { ipAddress: expect.any(String) };

test.each<{
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  service: keyof typeof services;
  args: unknown[];
}>([
  {
    path: "/auth/initiate",
    body: { state: "s".repeat(1024), nonce: "n".repeat(1024) },
    service: "initiateOIDC",
    args: ["s".repeat(1024), "n".repeat(1024), metadata],
  },
  {
    path: "/auth/callback",
    body: { ...callback, code: "c".repeat(2048) },
    service: "authenticate",
    args: ["c".repeat(2048), "state", "nonce", "verifier", metadata],
  },
  { path: `/dailySong?timeZone=${LA}`, service: "mainSong", args: [LA_DATE] },
  { path: `/dailySong?timeZone=${LONDON}`, service: "mainSong", args: [LONDON_DATE] },
  {
    path: "/stats",
    body: { score: 0, timeZone: LA },
    service: "mainStats",
    args: [LA_DATE, 0],
  },
  {
    path: `/playlist/${SPOTIFY_ID}/dailySong?timeZone=${LA}`,
    service: "customSong",
    args: [SPOTIFY_ID, LA_DATE, false],
  },
  {
    path: `/playlist/${SPOTIFY_ID}/dailySong?timeZone=${LONDON}&r=1`,
    service: "customSong",
    args: [SPOTIFY_ID, LONDON_DATE, true],
  },
  {
    path: `/playlist/${SPOTIFY_ID}/dailySong?timeZone=${LA}&r=2`,
    service: "customSong",
    args: [SPOTIFY_ID, LA_DATE, false],
  },
  { path: `/playlist/${SPOTIFY_ID}/allSongs`, service: "customTracks", args: [SPOTIFY_ID] },
  {
    path: `/playlist/${SPOTIFY_ID}/stats`,
    body: { score: 6, timeZone: LA },
    service: "customStats",
    args: [SPOTIFY_ID, LA_DATE, 6],
  },
  { path: `/user/${USER_ID}/fetch-data`, headers: SIGNED_IN, service: "getUser", args: [USER_ID] },
  {
    path: `/user/${USER_ID}/post-data`,
    body: syncBody,
    headers: SIGNED_IN,
    service: "updateUser",
    args: [USER_ID, syncBody],
  },
])("$path passes its input to $service", async ({ path, body, headers, service, args }) => {
  const { status } = await request(path, body, headers);

  expect(status).toBeLessThan(300);
  expect(services[service].mock.calls).toEqual([args]);
});

test.each<{
  case: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  location: "params" | "query" | "body";
  field: string;
}>([
  {
    case: "a missing state",
    path: "/auth/initiate",
    body: { nonce: "nonce" },
    location: "body",
    field: "state",
  },
  {
    case: "an empty nonce",
    path: "/auth/initiate",
    body: { state: "state", nonce: "" },
    location: "body",
    field: "nonce",
  },
  {
    case: "an oversized state",
    path: "/auth/initiate",
    body: { state: "s".repeat(1025), nonce: "nonce" },
    location: "body",
    field: "state",
  },
  {
    case: "a code that is an array",
    path: "/auth/callback",
    body: { ...callback, code: ["code"] },
    location: "body",
    field: "code",
  },
  {
    case: "an oversized code",
    path: "/auth/callback",
    body: { ...callback, code: "c".repeat(2049) },
    location: "body",
    field: "code",
  },
  ...(["state", "nonce", "code_verifier"] as const).map((field) => ({
    case: `an oversized ${field}`,
    path: "/auth/callback",
    body: { ...callback, [field]: "x".repeat(1025) },
    location: "body" as const,
    field,
  })),
  { case: "no time zone", path: "/dailySong", location: "query", field: "timeZone" },
  {
    case: "an unknown time zone",
    path: "/dailySong?timeZone=Mars/Base",
    location: "query",
    field: "timeZone",
  },
  {
    case: "a repeated time zone",
    path: `/dailySong?timeZone=${LA}&timeZone=${LA}`,
    location: "query",
    field: "timeZone",
  },
  {
    case: "a time zone in the query of a POST",
    path: `/stats?timeZone=${LA}`,
    body: { score: 1 },
    location: "body",
    field: "timeZone",
  },
  ...[7, -1, 2.5, "3", "", null, [3], []].map((score) => ({
    case: `a score of ${JSON.stringify(score)}`,
    path: "/stats",
    body: { score, timeZone: LA },
    location: "body" as const,
    field: "score",
  })),
  {
    case: "a short playlist ID",
    path: `/playlist/${SPOTIFY_ID.slice(1)}/dailySong?timeZone=${LA}`,
    location: "params",
    field: "playlistId",
  },
  {
    case: "no time zone",
    path: `/playlist/${SPOTIFY_ID}/dailySong`,
    location: "query",
    field: "timeZone",
  },
  {
    case: "a long playlist ID",
    path: `/playlist/${SPOTIFY_ID}x/allSongs`,
    location: "params",
    field: "playlistId",
  },
  {
    case: "a playlist ID that would change the Spotify URL",
    path: `/playlist/${encodeURIComponent("../search?q=0123456789")}/allSongs`,
    location: "params",
    field: "playlistId",
  },
  {
    case: "a missing score",
    path: `/playlist/${SPOTIFY_ID}/stats`,
    body: { timeZone: LA },
    location: "body",
    field: "score",
  },
  {
    case: "a short user ID",
    path: "/user/123/fetch-data",
    headers: SIGNED_IN,
    location: "params",
    field: "id",
  },
  {
    case: "a short user ID",
    path: "/user/123/post-data",
    body: syncBody,
    headers: SIGNED_IN,
    location: "params",
    field: "id",
  },
  {
    case: "a sync without main",
    path: `/user/${USER_ID}/post-data`,
    body: { custom: {} },
    headers: SIGNED_IN,
    location: "body",
    field: "main",
  },
  {
    case: "a sync that is not JSON",
    path: `/user/${USER_ID}/post-data`,
    body: JSON.stringify(syncBody),
    headers: { ...SIGNED_IN, "Content-Type": "text/plain" },
    location: "body",
    field: "main",
  },
])("rejects $case on $path", async ({ path, body, headers, location, field }) => {
  const { status, json } = await request(path, body, headers);

  expect(status).toBe(400);
  expect(json.message).toBe("Invalid request");
  expect(json.errors).toContainEqual({
    type: "field",
    msg: expect.any(String),
    location,
    path: field,
  });
  expectNoServiceCalled();
});

test("reports every invalid field in every part, without the submitted values", async () => {
  const { json, text } = await request("/playlist/secret-id/stats", {
    score: "secret-score",
    timeZone: "secret-zone",
  });

  const fields = json.errors.map((e: { location: string; path: string }) => [e.location, e.path]);
  expect(fields).toEqual([
    ["params", "playlistId"],
    ["body", "score"],
    ["body", "timeZone"],
  ]);
  expect(text).not.toContain("secret");
});

test("stores the valid results of a sync and logs how many it dropped", async () => {
  const valid = { id: 1, score: 0, hasStarted: true, hasFinished: false, guessList: [] };
  const body = { main: [valid, { ...valid, score: 7 }], custom: { "bad-key": [valid] } };

  const { status } = await request(`/user/${USER_ID}/post-data`, body, SIGNED_IN);

  expect(status).toBe(201);
  expect(services.updateUser).toHaveBeenCalledWith(USER_ID, { main: [valid], custom: {} });
  expect(Logger.warn).toHaveBeenCalledWith(expect.any(String), { userId: USER_ID, invalid: 2 });
});

test.each([
  { case: "no session, even with invalid input", id: "123", headers: {} },
  { case: "another user's session", id: "9".repeat(21), headers: SIGNED_IN },
])("user routes answer 401 for $case", async ({ id, headers }) => {
  const responses = await Promise.all([
    request(`/user/${id}/fetch-data`, undefined, headers),
    request(`/user/${id}/post-data`, syncBody, headers),
  ]);

  expect(responses.map(({ status }) => status)).toEqual([401, 401]);
  expectNoServiceCalled();
});
