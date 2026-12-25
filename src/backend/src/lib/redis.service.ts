import { setTimeout as sleep } from "node:timers/promises";
import config from "@/config";
import client from "@/lib/redis.client";
import { HttpException, InternalServerErrorException } from "@/utils/errors.utils";
import Logger from "@/lib/logger";
import { redisMetrics } from "@/metrics/redis.metrics";
import { startTimer } from "@/metrics/registry";

// A script, not MULTI: the client queues transactions while it reconnects, despite
// disableOfflineQueue, so callers would hang through an outage. Subtracting from a counter that has
// expired or reached zero does nothing, or it would leave credit for the next window.
const ADD_TO_WINDOW = `
local amount = tonumber(ARGV[1])
if amount < 0 and tonumber(redis.call("GET", KEYS[1]) or "0") <= 0 then
  return { 0, 0 }
end
local count = redis.call("INCRBY", KEYS[1], amount)
redis.call("PEXPIRE", KEYS[1], ARGV[2], "NX")
return { count, redis.call("PTTL", KEYS[1]) }
`;

/** Counting runs before every request, so a stalled Redis must not hold it up for long. */
const ADD_TO_WINDOW_TIMEOUT_MS = 500;

/**
 * Helper to measure operation duration and record metrics
 */
async function withMetrics<T>(
  operation: string,
  fn: () => Promise<T>,
  options: {
    isCacheOperation?: boolean;
    checkHit?: (result: T) => boolean;
  } = {},
): Promise<T> {
  const end = startTimer();
  try {
    const result = await fn();
    const duration = end();

    // Determine if this was a cache hit (for GET operations)
    const isHit = options.checkHit ? options.checkHit(result) : false;

    redisMetrics.recordOperation(
      operation,
      "success",
      duration,
      options.isCacheOperation ?? false,
      isHit,
    );
    return result;
  } catch (error) {
    redisMetrics.recordOperation(operation, "error", end());
    throw error;
  }
}

export class RedisService {
  static {
    client.on("ready", () => redisMetrics.setConnectionStatus(true));
    client.on("end", () => redisMetrics.setConnectionStatus(false));
    client.on("reconnecting", () => redisMetrics.setConnectionStatus(false));
  }

  /**
   * Connect to Redis.
   */
  static async connect(): Promise<void> {
    if (client.isOpen) {
      Logger.warn("Redis is already connected");
      return;
    }

    try {
      await client.connect();
      Logger.info("Redis connected successfully");
    } catch (error) {
      Logger.error("Failed to connect to Redis", { error });
      if (config.env === "production") throw new InternalServerErrorException();
      throw new HttpException(500, "Failed to connect to Redis");
    }
  }

  /**
   * Disconnect from Redis.
   */
  static async disconnect(): Promise<void> {
    if (!client.isOpen) {
      Logger.warn("Redis is already disconnected");
      return;
    }

    try {
      // While the client is reconnecting, quit() waits for a connection that may never come.
      if (client.isReady) await client.quit();
      else client.destroy();
      Logger.info("Redis disconnected successfully");
    } catch (error) {
      Logger.error("Failed to disconnect from Redis", { error });
    }
  }

  /**
   * Check if Redis is connected and ready to accept commands.
   */
  static isRedisConnected(): boolean {
    return client.isReady;
  }

  /**
   * Set a string value with optional TTL (time to live).
   *
   * @param key the key to set
   * @param value the string value to set
   * @param ttl the time to live in seconds (optional)
   */
  static async setString(key: string, value: string, ttl?: number): Promise<void> {
    return withMetrics(RedisService.setString.name, async () => {
      try {
        if (ttl) {
          await client.setEx(key, ttl, value);
        } else {
          await client.set(key, value);
        }
      } catch (error) {
        Logger.error(`Error setting string for key ${key}`, { error });
        if (config.env === "production") throw new InternalServerErrorException();
        throw new HttpException(500, `Failed to set string for key ${key}`);
      }
    });
  }

  /**
   * Get a string value by key.
   *
   * @param key the key to get the value for
   * @returns the string value or null if not found
   */
  static async getString(key: string): Promise<string | null> {
    return withMetrics(
      RedisService.getString.name,
      async () => {
        try {
          return await client.get(key);
        } catch (error) {
          Logger.error(`Error getting string for key ${key}`, { error });
          if (config.env === "production") throw new InternalServerErrorException();
          throw new HttpException(500, `Failed to get string for key ${key}`);
        }
      },
      {
        isCacheOperation: true,
        checkHit: (result) => result !== null,
      },
    );
  }

  /**
   * Set a JSON object as a string with optional TTL (time to live).
   *
   * @param key the key to set
   * @param value the JSON object to set
   * @param ttl the time to live in seconds (optional)
   */
  static async setJSON<T>(key: string, value: T, ttl?: number): Promise<void> {
    return withMetrics(RedisService.setJSON.name, async () => {
      try {
        const jsonString = JSON.stringify(value);
        if (ttl) {
          await client.setEx(key, ttl, jsonString);
        } else {
          await client.set(key, jsonString);
        }
      } catch (error) {
        Logger.error(`Error setting JSON for key ${key}`, { error });
        if (config.env === "production") throw new InternalServerErrorException();
        throw new HttpException(500, `Failed to set JSON for key ${key}`);
      }
    });
  }

  /**
   * Get a JSON object by key.
   *
   * @param key the key to get the JSON object for
   * @returns the JSON object or null if not found
   */
  static async getJSON<T>(key: string): Promise<T | null> {
    return withMetrics(
      RedisService.getJSON.name,
      async () => {
        try {
          const jsonString = await client.get(key);
          if (!jsonString) return null;
          return JSON.parse(jsonString) as T;
        } catch (error) {
          Logger.error(`Error getting JSON for key ${key}`, { error });
          if (config.env === "production") throw new InternalServerErrorException();
          throw new HttpException(500, `Failed to get JSON for key ${key}`);
        }
      },
      {
        isCacheOperation: true,
        checkHit: (result) => result !== null,
      },
    );
  }

  /**
   * Delete a key from Redis.
   *
   * @param key the key to delete
   * @returns true if the key was deleted, false if it did not exist
   */
  static async delete(key: string): Promise<boolean> {
    return withMetrics(RedisService.delete.name, async () => {
      try {
        const result = await client.del(key);
        return result > 0;
      } catch (error) {
        Logger.error(`Error deleting key ${key}`, { error });
        if (config.env === "production") throw new InternalServerErrorException();
        throw new HttpException(500, `Failed to delete key ${key}`);
      }
    });
  }

  /**
   * Check if a key exists in Redis.
   *
   * @param key the key to check
   * @returns true if the key exists, false otherwise
   */
  static async exists(key: string): Promise<boolean> {
    return withMetrics(RedisService.exists.name, async () => {
      try {
        const result = await client.exists(key);
        return result === 1;
      } catch (error) {
        Logger.error(`Error checking existence of key ${key}`, { error });
        if (config.env === "production") throw new InternalServerErrorException();
        throw new HttpException(500, `Failed to check existence of key ${key}`);
      }
    });
  }

  /**
   * Set an expiration time for a key in Redis.
   *
   * @param key the key to set expiration for
   * @param seconds the number of seconds until expiration
   * @returns the number of keys that were set to expire
   */
  static async expire(key: string, seconds: number): Promise<number> {
    return withMetrics(RedisService.expire.name, async () => {
      try {
        return await client.expire(key, seconds);
      } catch (error) {
        Logger.error(`Error setting expiration for key ${key}`, { error });
        if (config.env === "production") throw new InternalServerErrorException();
        throw new HttpException(500, `Failed to set expiration for key ${key}`);
      }
    });
  }

  /**
   * Add to a counter that expires a fixed time after it is first written and never goes below
   * zero. Fails fast when Redis is offline or slow.
   *
   * @param key the counter's key
   * @param amount the amount to add; negative to subtract
   * @param windowMs the counter's lifetime in milliseconds, used only when the key is new
   * @returns the counter's new value and the milliseconds until it expires
   */
  static async addToWindow(
    key: string,
    amount: number,
    windowMs: number,
  ): Promise<{ count: number; expiresInMs: number }> {
    return withMetrics(RedisService.addToWindow.name, async () => {
      try {
        const reply = await Promise.race([
          client.eval(ADD_TO_WINDOW, {
            keys: [key],
            arguments: [amount.toString(), windowMs.toString()],
          }),
          sleep(ADD_TO_WINDOW_TIMEOUT_MS, undefined, { ref: false }).then(() => {
            throw new Error(`No reply from Redis within ${ADD_TO_WINDOW_TIMEOUT_MS} ms`);
          }),
        ]);
        const [count, expiresInMs] = reply as [number, number];
        return { count, expiresInMs };
      } catch (error) {
        Logger.error(`Error adding to counter ${key}`, { error });
        if (config.env === "production") throw new InternalServerErrorException();
        throw new HttpException(500, `Failed to add to counter ${key}`);
      }
    });
  }
}
