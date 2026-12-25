import { Request, Response, NextFunction } from "express";
import {
  httpRequestsTotal,
  httpRequestDuration,
  httpRequestsInFlight,
} from "@/metrics/http.metrics";
import { startTimer } from "@/metrics/registry";
import morgan from "morgan";
import Logger from "@/lib/logger";

/**
 * Operational endpoints: tracked in metrics but excluded from logs.
 * - /api/metrics: avoid self-referential log noise from Grafana Agent scrapes
 * - /api/health: avoid noise from Docker health checks
 */
const OPERATIONAL_PATHS = ["/api/metrics", "/api/health"];

/**
 * All routes that should be tracked in metrics (operational + application).
 * Everything else is unrecognized traffic (bots, scanners) and is silently ignored.
 */
const KNOWN_ROUTE_PREFIXES = [
  ...OPERATIONAL_PATHS,
  "/api/dailySong",
  "/api/allSongs",
  "/api/stats",
  "/api/playlist",
  "/api/auth",
  "/api/user",
];

// Helpers

export function getFullPath(req: Request): string {
  return (req.baseUrl || "") + (req.path || "");
}

function findKnownPrefix(fullPath: string): string | undefined {
  return KNOWN_ROUTE_PREFIXES.find(
    (prefix) => fullPath === prefix || fullPath.startsWith(prefix + "/"),
  );
}

function segments(path: string): string[] {
  return path.split("/").filter(Boolean);
}

/**
 * The matched route's full pattern, such as "/api/playlist/:playlistId/stats". Express clears
 * req.baseUrl when a handler passes on an error, so the mount path comes from the URL instead: it
 * is whatever precedes the segments the route itself matched.
 */
function fullRoutePattern(fullPath: string, routePath: string): string {
  const parts = segments(fullPath);
  const mount = parts.slice(0, parts.length - segments(routePath).length);
  return `/${mount.join("/")}${routePath}`;
}

export function isOperationalRoute(fullPath: string): boolean {
  return OPERATIONAL_PATHS.some(
    (prefix) => fullPath === prefix || fullPath.startsWith(prefix + "/"),
  );
}

// Middleware

/**
 * Collect HTTP request metrics: count, duration, and in-flight gauge.
 *
 * Behavior by route type:
 * - Known application routes → full metrics
 * - Operational routes (/health, /metrics) → full metrics (but no logs, see morgan)
 * - Unrecognized routes (bot/scanner traffic) → skipped entirely
 */
export function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const fullPath = getFullPath(req);
  const knownPrefix = findKnownPrefix(fullPath);

  // Unrecognized traffic — no metrics at all
  if (!knownPrefix) return next();

  const end = startTimer();
  httpRequestsInFlight.inc();

  res.on("finish", () => {
    // Never the raw path: every distinct label stays in memory until the process exits.
    const route = req.route?.path ? fullRoutePattern(fullPath, req.route.path) : knownPrefix;
    const labels = {
      method: req.method,
      route,
      status_code: res.statusCode.toString(),
    };

    httpRequestsTotal.inc(labels);
    httpRequestDuration.observe(labels, end());
    httpRequestsInFlight.dec();
  });

  next();
}

/**
 * Morgan middleware for structured HTTP request logging.
 * Skips operational endpoints (health/metrics) and unrecognized routes.
 * Only application endpoints produce log output.
 */
export const httpRequestLogger = morgan(
  (tokens, req, res) => {
    return JSON.stringify({
      method: tokens.method(req, res),
      url: tokens.url(req, res),
      status: Number(tokens.status(req, res)),
      contentLength: Number(tokens.res(req, res, "content-length") || 0),
      responseTime: Number(tokens["response-time"](req, res) || 0),
      remoteAddr: tokens["remote-addr"](req, res),
      userAgent: tokens["user-agent"](req, res),
      httpVersion: tokens["http-version"](req, res),
    });
  },
  {
    skip: (req: Request) => {
      const fullPath = getFullPath(req);
      return !findKnownPrefix(fullPath) || isOperationalRoute(fullPath);
    },
    stream: {
      write: (message: string) => {
        try {
          Logger.http("Incoming Request", JSON.parse(message));
        } catch (error) {
          Logger.error("Failed to parse HTTP log message", { error });
          Logger.http(message.trim());
        }
      },
    },
  },
);
