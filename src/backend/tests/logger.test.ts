import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import config from "@/config";

it("sends logs to Loki when flushed, without handling signals itself", async () => {
  const bodies: string[] = [];
  const loki = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    bodies.push(body);
    res.writeHead(204).end();
  }).listen(0, "127.0.0.1");
  await once(loki, "listening");
  const signalHandlers = process.listenerCount("SIGTERM");

  // The logger adds the Loki transport when it is first imported, and only in production.
  Object.assign(config, {
    env: "production",
    grafana: {
      lokiHost: `http://127.0.0.1:${(loki.address() as AddressInfo).port}`,
      lokiUser: "user",
      lokiToken: "token",
    },
  });
  const { default: Logger } = await import("@/lib/logger");
  // A handler added by the transport would end the process before open requests finish.
  expect(process.listenerCount("SIGTERM")).toBe(signalHandlers);

  Logger.info("last words");
  await Logger.flush();
  expect(bodies.join()).toContain("last words");

  loki.closeAllConnections();
  loki.close();
});
