import { inspect } from "util";
import Logger from "@/lib/logger";
import { registry } from "@/metrics/registry";
import { startNeonUsagePolling } from "@/metrics/neon.metrics";

const API_KEY = "napi_test_secret_key_do_not_log";
const PROJECT_ID = "test-project-123";
const CREDENTIALS = { apiKey: API_KEY, projectId: PROJECT_ID };
const MINUTE = 60 * 1000;

const fetchMock = jest.fn<Promise<Response>, Parameters<typeof fetch>>();

function okResponse(project: Record<string, unknown>): Response {
  return { ok: true, status: 200, json: async () => ({ project }) } as Response;
}

function statusResponse(status: number): Response {
  return { ok: false, status, json: async () => ({}) } as Response;
}

async function gaugeValue(name: string): Promise<number | undefined> {
  const metric = await registry.getSingleMetric(name)?.get();
  return metric?.values[0]?.value;
}

// setImmediate stays real so tests can drain the poller's promise chain.
const flush = () => new Promise((resolve) => setImmediate(resolve));

async function advance(ms: number) {
  jest.advanceTimersByTime(ms);
  await flush();
}

describe("startNeonUsagePolling", () => {
  let stop: () => void = () => {};
  const originalFetch = global.fetch;
  const loggerSpies: jest.SpyInstance[] = [];

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["setImmediate"] });
    fetchMock.mockReset();
    global.fetch = fetchMock as typeof fetch;
    for (const level of ["error", "warn", "info", "http"] as const) {
      loggerSpies.push(jest.spyOn(Logger, level).mockImplementation(() => {}));
    }
  });

  afterEach(() => {
    stop();
    stop = () => {};
    global.fetch = originalFetch;
    loggerSpies.splice(0).forEach((spy) => spy.mockRestore());
    jest.useRealTimers();
  });

  it("polls at start and every 15 minutes, updating both gauges", async () => {
    fetchMock
      .mockResolvedValueOnce(okResponse({ compute_time_seconds: 1200, data_transfer_bytes: 5000 }))
      .mockResolvedValueOnce(okResponse({ compute_time_seconds: 1800, data_transfer_bytes: 9000 }));

    stop = startNeonUsagePolling(CREDENTIALS);
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://console.neon.tech/api/v2/projects/${PROJECT_ID}`);
    expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${API_KEY}`);
    expect(await gaugeValue("tunele_neon_compute_time_seconds")).toBe(1200);
    expect(await gaugeValue("tunele_neon_data_transfer_bytes")).toBe(5000);
    expect(await gaugeValue("tunele_neon_last_poll_success_timestamp_seconds")).toBe(
      Date.now() / 1000,
    );

    await advance(15 * MINUTE - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await advance(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await gaugeValue("tunele_neon_compute_time_seconds")).toBe(1800);
    expect(await gaugeValue("tunele_neon_data_transfer_bytes")).toBe(9000);
  });

  it.each([
    ["API key", { apiKey: "", projectId: PROJECT_ID }],
    ["project ID", { apiKey: API_KEY, projectId: "" }],
  ])("does nothing when the %s is empty", async (_missing, credentials) => {
    const setIntervalSpy = jest.spyOn(global, "setInterval");

    stop = startNeonUsagePolling(credentials);
    await advance(60 * MINUTE);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    setIntervalSpy.mockRestore();
  });

  it("keeps the last good values when a poll fails or returns non-numeric fields", async () => {
    fetchMock
      .mockResolvedValueOnce(okResponse({ compute_time_seconds: 3000, data_transfer_bytes: 7000 }))
      .mockResolvedValueOnce(statusResponse(503))
      .mockResolvedValueOnce(
        okResponse({ compute_time_seconds: "4000", data_transfer_bytes: 8000 }),
      );

    stop = startNeonUsagePolling(CREDENTIALS);
    await flush();
    const firstSuccess = Date.now() / 1000;
    await advance(15 * MINUTE);

    expect(await gaugeValue("tunele_neon_compute_time_seconds")).toBe(3000);
    expect(await gaugeValue("tunele_neon_data_transfer_bytes")).toBe(7000);

    await advance(15 * MINUTE);

    expect(await gaugeValue("tunele_neon_compute_time_seconds")).toBe(3000);
    expect(await gaugeValue("tunele_neon_data_transfer_bytes")).toBe(8000);
    // Neither the failed poll nor the partial one counts as a success.
    expect(await gaugeValue("tunele_neon_last_poll_success_timestamp_seconds")).toBe(firstSuccess);
  });

  it("cancels the body of a failed response", async () => {
    const cancel = jest.fn().mockResolvedValue(undefined);
    fetchMock.mockResolvedValueOnce({
      ...statusResponse(503),
      body: { cancel },
    } as unknown as Response);

    stop = startNeonUsagePolling(CREDENTIALS);
    await flush();

    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("warns at most once an hour and never logs the API key", async () => {
    // A client error that carries the request headers, the way axios errors do.
    const leakyError = Object.assign(new Error(`Request failed: Bearer ${API_KEY}`), {
      config: { headers: { Authorization: `Bearer ${API_KEY}` } },
    });
    fetchMock
      .mockRejectedValueOnce(leakyError)
      .mockResolvedValueOnce(statusResponse(401))
      .mockResolvedValueOnce(statusResponse(500))
      .mockRejectedValueOnce(leakyError)
      .mockResolvedValueOnce(statusResponse(429));

    stop = startNeonUsagePolling(CREDENTIALS);
    await flush();
    await advance(15 * MINUTE);
    await advance(15 * MINUTE);
    await advance(15 * MINUTE);

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(Logger.warn).toHaveBeenCalledTimes(1);

    await advance(15 * MINUTE);

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(Logger.warn).toHaveBeenCalledTimes(2);
    expect(Logger.warn).toHaveBeenLastCalledWith(expect.any(String), { status: 429 });

    // inspect, unlike JSON.stringify, includes an Error's message and stack.
    const logged = inspect(
      loggerSpies.flatMap((spy) => spy.mock.calls),
      { depth: null },
    );
    expect(logged).not.toContain(API_KEY);
  });
});
