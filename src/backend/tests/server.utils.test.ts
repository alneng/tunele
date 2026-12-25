import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { closeDatabase } from "@/db";
import { RedisService } from "@/lib/redis.service";
import { gracefulShutdown } from "@/utils/server.utils";

jest.mock("@/db", () => ({ closeDatabase: jest.fn() }));
jest.mock("@/lib/redis.service");

const events: string[] = [];
let exit: jest.SpyInstance;

beforeEach(() => {
  events.length = 0;
  exit = jest.spyOn(process, "exit").mockImplementation(((code: number) => {
    events.push(`exit ${code}`);
  }) as never);
  jest.mocked(RedisService.disconnect).mockImplementation(async () => void events.push("redis"));
  jest.mocked(closeDatabase).mockImplementation(async () => void events.push("database"));
});

afterEach(() => {
  exit.mockRestore();
  jest.useRealTimers();
});

/** Starts a server and sends it a request that stays open until `respond` is called. */
async function serverWithOpenRequest() {
  let respond!: () => void;
  let received!: () => void;
  const arrived = new Promise<void>((resolve) => (received = resolve));
  const server: Server = createServer((_req, res) => {
    respond = () => {
      events.push("response");
      res.end("done");
    };
    received();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const response = fetch(`http://127.0.0.1:${port}`).then((res) => res.text());
  await arrived;
  return { server, response, respond };
}

it("finishes open requests before closing Redis and Postgres", async () => {
  const { server, response, respond } = await serverWithOpenRequest();

  const shutdown = gracefulShutdown(server, "SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(events).toEqual([]);

  respond();
  await expect(response).resolves.toBe("done");
  await shutdown;
  expect(events).toEqual(["response", "redis", "database", "exit 0"]);
});

it("exits with an error when a request never finishes", async () => {
  const { server, response, respond } = await serverWithOpenRequest();

  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
  const shutdown = gracefulShutdown(server, "SIGTERM");
  jest.advanceTimersByTime(20_000);
  expect(events).toEqual(["exit 1"]);

  jest.useRealTimers();
  respond();
  await response;
  await shutdown;
});
