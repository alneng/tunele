import type { Server } from "node:http";
import { promisify } from "node:util";
import { closeDatabase } from "@/db";
import { RedisService } from "@/lib/redis.service";
import Logger from "@/lib/logger";
import { describeError } from "@/utils/errors.utils";

/**
 * Attempts to connect to Redis with exponential backoff retry.
 *
 * @param maxRetries the maximum number of retry attempts
 * @param baseDelay the base delay in milliseconds before retrying
 */
export async function connectToRedisWithRetry(maxRetries = 5, baseDelay = 1000) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      Logger.info(`Attempting to connect to Redis (attempt ${attempt}/${maxRetries})`);
      await RedisService.connect();
      Logger.info("Successfully connected to Redis");
      return;
    } catch (error) {
      Logger.error(`Redis connection attempt ${attempt} failed`, {
        error,
      });

      if (attempt === maxRetries) {
        Logger.error("Max Redis connection attempts reached. Shutting down application.");
        process.exit(1);
      }

      // Exponential backoff: delay = baseDelay * 2^(attempt-1)
      const delay = baseDelay * Math.pow(2, attempt - 1);
      Logger.info(`Retrying Redis connection in ${delay}ms...`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

// With the 5 s preStop sleep, must end before terminationGracePeriodSeconds in
// k8s/base/api-deployment.yaml, or Kubernetes kills the process first.
const SHUTDOWN_TIMEOUT_MS = 20_000;

/**
 * Finishes in-flight requests, closes Redis and Postgres, then exits.
 *
 * @param server the HTTP server to stop
 * @param signal the signal that triggered the shutdown (e.g., SIGTERM, SIGINT)
 */
export const gracefulShutdown = async (server: Server, signal: string) => {
  Logger.info(`Received ${signal}. Starting graceful shutdown...`);

  setTimeout(() => {
    Logger.error("Graceful shutdown timed out", { timeoutMs: SHUTDOWN_TIMEOUT_MS });
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  try {
    // Requests still use both stores, so the server has to drain first.
    await promisify(server.close.bind(server))();
    await Promise.all([RedisService.disconnect(), closeDatabase()]);
    Logger.info("Graceful shutdown complete");
  } catch (error) {
    Logger.error("Error during graceful shutdown", { error: describeError(error) });
  }

  process.exit(0);
};
