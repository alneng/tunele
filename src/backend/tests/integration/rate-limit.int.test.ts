import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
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
  app.use((_req, res) => void res.status(200).end());
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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
  client = createClient({
    url: `redis://${container.getHost()}:${container.getMappedPort(6379)}`,
    disableOfflineQueue: true,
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

it.each(["/api/health", "/api/health/live", "/api/metrics"])("never limits %s", async (path) => {
  expect(await statuses(path, 8)).toEqual(Array(8).fill(200));
});

it("lets requests through when Redis is down", async () => {
  client.destroy();
  expect(await statuses("/api/dailySong", 6)).toEqual(Array(6).fill(200));
});
