import { NextFunction, Request, Response } from "express";
import { RateLimitException } from "@/utils/errors.utils";
import config from "@/config";
import rateLimit from "express-rate-limit";
import { RedisRateLimitStore } from "@/lib/rate-limit.store";
import { getFullPath, isOperationalRoute } from "@/middleware/http.middleware";

const rateLimitHandler = (_req: Request, _res: Response, next: NextFunction) => {
  next(new RateLimitException());
};

/**
 * Create a rate limiter middleware for the API. Only applies in production.
 *
 * @returns a rate limiter middleware factory
 */
export const createRateLimiter = () => {
  if (config.env === "production") {
    return rateLimit({
      windowMs: config.rateLimit.windowMs,
      max: config.rateLimit.max,
      standardHeaders: true,
      legacyHeaders: false,
      skipFailedRequests: true,
      // Every replica's health probes come from the same node IP, so counting them together would
      // exceed the limit and get healthy pods restarted.
      skip: (req) => isOperationalRoute(getFullPath(req)),
      store: new RedisRateLimitStore("global"),
      passOnStoreError: true,
      handler: rateLimitHandler,
      validate: { trustProxy: false },
    });
  }

  // Return a pass-through middleware for non-production environments
  return (_req: Request, _res: Response, next: NextFunction) => next();
};

/**
 * Stricter rate limiter for auth endpoints. Protects against brute force,
 * credential stuffing, and auth-related DoS. Only applies in production.
 *
 * Limits: 20 requests per 10 minutes per IP.
 *
 * @returns a rate limiter middleware factory
 */
export const createAuthRateLimiter = () => {
  if (config.env === "production") {
    return rateLimit({
      windowMs: config.rateLimit.authWindowMs,
      max: config.rateLimit.authMax,
      standardHeaders: true,
      legacyHeaders: false,
      skipFailedRequests: true,
      store: new RedisRateLimitStore("auth"),
      passOnStoreError: true,
      handler: rateLimitHandler,
      validate: { trustProxy: false },
    });
  }

  return (_req: Request, _res: Response, next: NextFunction) => next();
};
