import type { Server } from "http";
import type { AddressInfo } from "net";
import { randomBytes } from "crypto";
import express from "express";
import cookieParser from "cookie-parser";
import apiRouter from "@/api";
import { httpRequestsTotal } from "@/metrics/http.metrics";
import { RedisService } from "@/lib/redis.service";
import { metricsMiddleware } from "@/middleware/http.middleware";
import { errorHandler, RateLimitException } from "@/utils/errors.utils";

jest.mock("@/db", () => jest.requireActual("@test/helpers/mockRepos").mockRepos());
jest.mock("@/lib/redis.service");
jest.mock("@/lib/logger");
jest.mock("@/controllers/custom-game.controllers", () => ({
  __esModule: true,
  default: {
    getDailySong: jest.fn(),
    getAllSongs: jest.fn((_req, res) => res.json([])),
    postStats: jest.fn(),
  },
}));

const SPOTIFY_ID = "3j36uXhFQxqCVUIeiampjP";
const RATE_LIMITED = { "x-test-rate-limited": "1" };

let server: Server;

async function request(path: string, headers: Record<string, string> = {}) {
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
  await response.text();
  return response.status;
}

async function routeLabels() {
  const { values } = await httpRequestsTotal.get();
  return [...new Set(values.map(({ labels }) => labels.route))];
}

beforeAll((done) => {
  const app = express();
  app.use(cookieParser());
  app.use(metricsMiddleware);
  // Stands in for the global limiter, which rejects before routing and is off outside production.
  app.use((req, _res, next) =>
    next(req.headers["x-test-rate-limited"] ? new RateLimitException() : undefined),
  );
  app.use("/api", apiRouter);
  app.use(errorHandler);
  server = app.listen(0, "127.0.0.1", done);
});

afterAll((done) => {
  server.close(done);
});

beforeEach(() => {
  httpRequestsTotal.reset();
});

test.each([
  { rejection: "no route matches", headers: {}, status: 404 },
  { rejection: "the limiter rejects", headers: RATE_LIMITED, status: 429 },
])("random paths share one route label when $rejection", async ({ headers, status }) => {
  const paths = Array.from({ length: 50 }, () => `/api/user/${randomBytes(8).toString("hex")}`);
  const statuses = await Promise.all(paths.map((path) => request(path, headers)));

  expect(new Set(statuses)).toEqual(new Set([status]));
  expect(await routeLabels()).toEqual(["/api/user"]);
});

test.each([
  { path: "/api/health/live", headers: {}, status: 200, route: "/api/health/live" },
  {
    path: `/api/playlist/${SPOTIFY_ID}/allSongs`,
    headers: {},
    status: 200,
    route: "/api/playlist/:playlistId/allSongs",
  },
  { path: "/api/dailySong", headers: RATE_LIMITED, status: 429, route: "/api/dailySong" },
])("labels $path as $route on $status", async ({ path, headers, status, route }) => {
  expect(await request(path, headers)).toBe(status);
  expect(await routeLabels()).toEqual([route]);
});

test("keeps the full route label when a handler passes on an error", async () => {
  jest.mocked(RedisService.getJSON).mockRejectedValueOnce(new Error("Redis is down"));

  expect(await request("/api/allSongs")).toBe(500);
  expect(await request("/api/user/123/fetch-data")).toBe(401);
  expect(await routeLabels()).toEqual(["/api/allSongs", "/api/user/:id/fetch-data"]);
});
