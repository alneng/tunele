import type { ClientRateLimitInfo, Options, Store } from "express-rate-limit";
import { RedisService } from "@/lib/redis.service";
import { CacheKeys } from "@/utils/redis.utils";

/** Counts hits in Redis so that every API replica enforces one shared limit. */
export class RedisRateLimitStore implements Store {
  /** Keeps limiters apart; express-rate-limit also reads it to detect double counting. */
  readonly prefix: string;
  private windowMs = 0;

  constructor(limiter: string) {
    this.prefix = CacheKeys.RATE_LIMIT(limiter);
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const { count, expiresInMs } = await RedisService.addToWindow(
      this.prefix + key,
      1,
      this.windowMs,
    );
    return { totalHits: count, resetTime: new Date(Date.now() + expiresInMs) };
  }

  async decrement(key: string): Promise<void> {
    try {
      await RedisService.addToWindow(this.prefix + key, -1, this.windowMs);
    } catch {
      // express-rate-limit calls this from a response event without handling rejections, so
      // throwing would crash the process. RedisService already logged the failure.
    }
  }

  async resetKey(key: string): Promise<void> {
    await RedisService.delete(this.prefix + key);
  }
}
