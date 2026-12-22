import type { Gauge } from "prom-client";
import { createMetrics } from "@/metrics/registry";
import Logger from "@/lib/logger";
import config from "@/config";

const m = createMetrics("neon");

const computeTimeSeconds = m.gauge(
  "compute_time_seconds",
  "Neon compute time used this billing period, weighted by compute size (CU-seconds)",
);

const dataTransferBytes = m.gauge(
  "data_transfer_bytes",
  "Neon egress used this billing period in bytes",
);

// The counters above keep their last value when polling breaks, so alerting on them alone would
// go quiet; alert on this going stale too.
const lastSuccessSeconds = m.gauge(
  "last_poll_success_timestamp_seconds",
  "Unix time of the last poll that updated both Neon usage gauges",
);

// Neon refreshes these counters about every 15 minutes, so polling faster only spends API quota.
// The project endpoint is control-plane only and never wakes a suspended compute.
const POLL_INTERVAL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const WARN_THROTTLE_MS = 60 * 60 * 1000;

export interface NeonCredentials {
  apiKey: string;
  projectId: string;
}

function setIfNumber(gauge: Gauge, value: unknown): boolean {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  gauge.set(value);
  return true;
}

/**
 * Poll the Neon project's usage counters into Prometheus gauges.
 * Does nothing unless both credentials are set, so preview, local and test runs stay silent.
 *
 * @param credentials - Neon API key and project ID; defaults to the app config
 * @returns A function that stops polling
 */
export function startNeonUsagePolling(credentials: NeonCredentials = config.neon): () => void {
  const { apiKey, projectId } = credentials;
  if (!apiKey || !projectId) return () => {};

  const url = `https://console.neon.tech/api/v2/projects/${encodeURIComponent(projectId)}`;
  let lastWarnAt: number | undefined;

  // Only the status goes in the log: client errors can carry the request's Authorization header.
  const warn = (status: number | "network_error" | "invalid_body") => {
    const now = Date.now();
    if (lastWarnAt !== undefined && now - lastWarnAt < WARN_THROTTLE_MS) return;
    lastWarnAt = now;
    Logger.warn("Neon usage poll failed", { status });
  };

  const poll = async () => {
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return warn("network_error");
    }

    if (!res.ok) {
      // An unread body keeps its connection busy until it is collected.
      res.body?.cancel().catch(() => {});
      return warn(res.status);
    }

    let project: Record<string, unknown> | undefined;
    try {
      project = ((await res.json()) as { project?: Record<string, unknown> }).project;
    } catch {
      return warn("invalid_body");
    }
    if (!project || typeof project !== "object") return warn("invalid_body");

    const computeSet = setIfNumber(computeTimeSeconds, project.compute_time_seconds);
    const transferSet = setIfNumber(dataTransferBytes, project.data_transfer_bytes);
    if (computeSet && transferSet) lastSuccessSeconds.set(Date.now() / 1000);
  };

  void poll();
  const timer = setInterval(() => void poll(), POLL_INTERVAL_MS).unref();

  return () => clearInterval(timer);
}
