/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import rideSystems from "./fixtures/ridesystems-vehicles.json";
import { parseRideSystemsVehicles } from "@/services/translocPoller";
import { ERROR_RETRY_MS, FAILURES_BEFORE_ERROR, INITIAL_FEED_STATE, POLL_MS, RETRY_MS, nextFeedState } from "@/lib/live/feed-state";
import { LiveController } from "@/lib/live/controller";

describe("reconnect policy", () => {
  it("retries every few seconds, then reports an error but keeps retrying slowly", () => {
    let s = INITIAL_FEED_STATE;
    for (let i = 1; i < FAILURES_BEFORE_ERROR; i++) {
      s = nextFeedState(s, { ok: false, error: "down" }, 1000 * i);
      expect(s.connection).toBe("reconnecting");
      expect(s.nextPollAt).toBe(1000 * i + RETRY_MS);
    }
    s = nextFeedState(s, { ok: false, error: "down" }, 50_000);
    expect(s).toMatchObject({ connection: "error", consecutiveFailures: FAILURES_BEFORE_ERROR, nextPollAt: 50_000 + ERROR_RETRY_MS });
    s = nextFeedState(s, { ok: true, vehicleCount: 3 }, 60_000);
    expect(s).toMatchObject({ connection: "live", consecutiveFailures: 0, lastError: null, lastSuccessAt: 60_000, nextPollAt: 60_000 + POLL_MS });
  });

  it("goes straight to error for a fatal problem", () => {
    const s = nextFeedState(INITIAL_FEED_STATE, { ok: false, error: "off", fatal: true, disabled: true }, 0);
    expect(s).toMatchObject({ connection: "error", disabled: true, nextPollAt: ERROR_RETRY_MS });
  });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("LiveController reconnecting", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  // Regression: the old controller only started polling if the very first request
  // succeeded, so one failed request left the app on the simulation forever.
  it("keeps polling after the first request fails, and recovers when the feed comes back", async () => {
    vi.useFakeTimers();
    const fixes = parseRideSystemsVehicles(rideSystems, { routeIds: ["67"] });
    vi.setSystemTime(Math.max(...fixes.map((f) => f.timestamp)) + 2000);
    let vehicleCalls = 0;
    let feedUp = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/vehicles") {
          vehicleCalls++;
          if (!feedUp) throw new TypeError("Failed to fetch");
          return json({ configured: true, status: "live", stale: false, vehicles: fixes });
        }
        if (url === "/api/weather") return json({ available: false });
        if (url === "/api/traffic") return json({ available: false, configured: false });
        throw new Error(`Unexpected ${url}`);
      }),
    );

    const live = new LiveController();
    live.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(vehicleCalls).toBe(1);
    expect(live.getSnapshot().feed.connection).toBe("reconnecting");

    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    expect(vehicleCalls).toBe(4);
    expect(live.getSnapshot().feed.connection).toBe("reconnecting");

    feedUp = true;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(live.getSnapshot().feed.connection).toBe("live");
    expect(live.getSnapshot().vehicles).toHaveLength(2);

    // Then it carries on at the normal rate.
    const before = vehicleCalls;
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(vehicleCalls).toBe(before + 2);
    live.stop();
  });

  it("reports a persistent outage as an error, keeps retrying, and polls at once when the browser comes back online", async () => {
    vi.useFakeTimers();
    let vehicleCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/vehicles") {
          vehicleCalls++;
          return json({ error: "boom" }, 500);
        }
        return json({ available: false, configured: false });
      }),
    );
    const live = new LiveController();
    live.start();
    await vi.advanceTimersByTimeAsync(RETRY_MS * FAILURES_BEFORE_ERROR);
    expect(live.getSnapshot().feed).toMatchObject({ connection: "error", lastError: "Can't reach the TrueTransit server (Server answered HTTP 500)." });
    const calls = vehicleCalls;
    await vi.advanceTimersByTimeAsync(ERROR_RETRY_MS);
    expect(vehicleCalls).toBe(calls + 1);

    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(vehicleCalls).toBe(calls + 2);

    live.stop();
    await vi.advanceTimersByTimeAsync(ERROR_RETRY_MS * 3);
    expect(vehicleCalls).toBe(calls + 2);
  });
});
