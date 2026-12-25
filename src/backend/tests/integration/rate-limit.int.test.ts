import type { Server } from "node:http";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import express from "express";
import { createClient } from "redis";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import config from "@/config";
import { createAuthRateLimiter, createRateLimiter } from "@/middleware/rate-limit.middleware";
import { errorHandler } from "@/utils/errors.utils";

// The real client reads its URL when imported, before the container has a port.
let client: ReturnType<typeof createClient>;
jest.mock("@/lib/redis.client", () => ({
  __esModule: true,
  default: new Proxy(
    {},
    {
      get: (_target, name) => {
        if (name === "on") return () => {};
        const value = client[name as keyof typeof client];
        return typeof value === "function" ? value.bind(client) : value;
      },
    },
  ),
}));

const WINDOW_MS = 1000;
const { env, rateLimit } = config;
const servers: Server[] = [];
let container: StartedTestContainer;
let replicas: string[];

/** An API replica: its own process-local limiters, sharing only Redis with the others. */
async function startReplica(): Promise<string> {
  const app = express();
  app.use(createRateLimiter());
  app.use("/api/auth", createAuthRateLimiter());
  app.get("/api/fails", (_req, res) => void res.status(500).end());
  app.get("/api/fails-late", (_req, res) => {
    setTimeout(() => res.status(500).end(), WINDOW_MS + 100);
  });
  app.use((_req, res) => void res.status(200).end());
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const redisSockets = new Set<Socket>();

// Docker Desktop keeps a stopped container's port open, so the client would not notice an outage.
// Going through this proxy lets the test cut the connection itself.
const redisProxy = createServer((socket) => {
  const upstream = connect(container.getMappedPort(6379), container.getHost());
  for (const end of [socket, upstream]) {
    redisSockets.add(end);
    end.on("error", () => {});
  }
  socket.pipe(upstream).pipe(socket);
});

function cutRedisConnection() {
  redisProxy.close();
  redisSockets.forEach((socket) => socket.destroy());
}

async function statuses(path: string, count: number): Promise<number[]> {
  const result: number[] = [];
  for (let i = 0; i < count; i++) {
    result.push((await fetch(replicas[i % replicas.length] + path)).status);
  }
  return result;
}

beforeAll(async () => {
  container = await new GenericContainer("redis:8-alpine").withExposedPorts(6379).start();
  await new Promise<void>((resolve) => redisProxy.listen(0, "127.0.0.1", resolve));
  client = createClient({
    url: `redis://127.0.0.1:${(redisProxy.address() as AddressInfo).port}`,
    disableOfflineQueue: true,
    // Long enough that a command queued until the next reconnect attempt misses the time limit.
    socket: { reconnectStrategy: () => 5000 },
  });
  client.on("error", () => {});
  await client.connect();

  // Limiters read these once, when created. The shared setup refuses to run outside the test env.
  Object.assign(config, {
    env: "production",
    rateLimit: { windowMs: WINDOW_MS, max: 4, authWindowMs: WINDOW_MS, authMax: 2 },
  });
  try {
    replicas = [await startReplica(), await startReplica()];
  } finally {
    Object.assign(config, { env, rateLimit });
  }
}, 60_000);

afterAll(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  if (client?.isOpen) client.destroy();
  cutRedisConnection();
  await container?.stop();
});

beforeEach(() => client.flushAll());

it("enforces one limit across replicas until the window ends", async () => {
  expect(await statuses("/api/dailySong", 6)).toEqual([200, 200, 200, 200, 429, 429]);
  await new Promise((resolve) => setTimeout(resolve, WINDOW_MS + 100));
  expect(await statuses("/api/dailySong", 1)).toEqual([200]);
});

it("counts the auth limit separately from the global one", async () => {
  expect(await statuses("/api/auth/login", 3)).toEqual([200, 200, 429]);
  expect(await statuses("/api/dailySong", 1)).toEqual([200]);
});

it("does not count failed requests", async () => {
  expect(await statuses("/api/fails", 8)).toEqual(Array(8).fill(500));
});

it("gives no extra requests when failures finish after their window", async () => {
  await Promise.all([1, 2, 3].map(() => statuses("/api/fails-late", 1)));
  expect(await statuses("/api/dailySong", 6)).toEqual([200, 200, 200, 200, 429, 429]);
});

it.each(["/api/health", "/api/health/live", "/api/metrics"])("never limits %s", async (path) => {
  expect(await statuses(path, 8)).toEqual(Array(8).fill(200));
});

it("lets requests through promptly when Redis stops replying", async () => {
  await client.sendCommand(["CLIENT", "PAUSE", "2000", "ALL"]);
  const start = Date.now();
  expect(await statuses("/api/dailySong", 1)).toEqual([200]);
  expect(Date.now() - start).toBeLessThan(1500);
});

// Last, because the connection stays cut.
it("lets requests through at once when Redis is down", async () => {
  cutRedisConnection();
  while (client.isReady) await new Promise((resolve) => setTimeout(resolve, 10));
  // The client must still be reconnecting, as in a real outage; a closed client fails differently.
  expect(client.isOpen).toBe(true);

  const start = Date.now();
  expect(await statuses("/api/dailySong", 6)).toEqual(Array(6).fill(200));
  expect(Date.now() - start).toBeLessThan(1000);
});
