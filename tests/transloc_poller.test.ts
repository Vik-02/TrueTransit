import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fixture from "./fixtures/transloc-vehicles.json";
import rideSystems from "./fixtures/ridesystems-vehicles.json";
import {
  DEFAULT_POLL_INTERVAL_MS,
  TranslocParseError,
  TranslocPoller,
  createTranslocPollerFromEnv,
  DEFAULT_ROUTE_IDS,
  DEFAULT_VEHICLES_URL,
  parseRideSystemsVehicles,
  parseTranslocVehicles,
  parseVehicles,
  type FetchLike,
} from "@/services/translocPoller";

/**
 * Issue #1: TransLoc API poller for UTS real-time telemetry.
 * The fixture follows the TransLoc OpenAPI 1.2 `vehicles.json` response shape;
 * the IDs and positions in it are sample values, not a recording of real buses.
 */

const GOLD = "4013970";
const URL = "https://feeds.example.test/transloc/vehicles.json?agencies=347";

function okResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

/** A fetch mock that answers each call with the next queued behaviour. */
function queuedFetch(...steps: (unknown | Error | number)[]) {
  const fn = vi.fn<FetchLike>(async () => {
    const step = steps.length > 1 ? steps.shift() : steps[0];
    if (step instanceof Error) throw step;
    if (typeof step === "number") return new Response("upstream error", { status: step });
    return okResponse(step);
  });
  return fn;
}

describe("parseTranslocVehicles", () => {
  it("extracts vehicle ID, call name, route ID and lat/long", () => {
    const fixes = parseTranslocVehicles(fixture);
    const bus = fixes.find((f) => f.vehicleId === "4011001")!;
    expect(bus).toMatchObject({ callName: "2101", routeId: GOLD, lat: 38.03862, lon: -78.51063, headingDeg: 180 });
  });

  it("converts the ISO-8601 last_updated_on timestamp to epoch milliseconds", () => {
    const bus = parseTranslocVehicles(fixture).find((f) => f.vehicleId === "4011001")!;
    expect(bus.timestamp).toBe(Date.parse("2026-11-04T14:05:08-05:00"));
  });

  it("converts speed from km/h to m/s", () => {
    const bus = parseTranslocVehicles(fixture).find((f) => f.vehicleId === "4011001")!;
    expect(bus.speedMps).toBeCloseTo(28.4 / 3.6, 5);
  });

  it("keeps only the requested route IDs", () => {
    const fixes = parseTranslocVehicles(fixture, { routeIds: [GOLD] });
    expect(fixes.map((f) => f.vehicleId)).toEqual(["4011001", "4011002"]);
    expect(fixes.every((f) => f.routeId === GOLD)).toBe(true);
  });

  it("skips malformed vehicle entries instead of failing the whole batch", () => {
    const ids = parseTranslocVehicles(fixture).map((f) => f.vehicleId);
    expect(ids).not.toContain("4011003"); // lat is not a number
    expect(ids).toHaveLength(3);
  });

  it("returns an empty list when the agency has no vehicles", () => {
    expect(parseTranslocVehicles({ data: {} })).toEqual([]);
    expect(parseTranslocVehicles({ data: { "347": [] } })).toEqual([]);
  });

  it("throws a TranslocParseError when the response has no data block", () => {
    expect(() => parseTranslocVehicles({ error: "Invalid key" })).toThrow(TranslocParseError);
    expect(() => parseTranslocVehicles(null)).toThrow(TranslocParseError);
  });
});

describe("TranslocPoller", () => {
  let clock: number;
  const now = () => clock;

  beforeEach(() => {
    vi.useFakeTimers();
    clock = Date.parse("2026-11-04T14:05:10-05:00");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const advance = async (ms: number) => {
    clock += ms;
    await vi.advanceTimersByTimeAsync(ms);
  };

  it("polls at 5-second intervals by default", () => {
    expect(DEFAULT_POLL_INTERVAL_MS).toBe(5000);
    expect(new TranslocPoller({ url: URL, fetchImpl: queuedFetch(fixture) }).intervalMs).toBe(5000);
  });

  it("fetches once on start and then every 5 s", async () => {
    const fetchImpl = queuedFetch(fixture);
    const poller = new TranslocPoller({ url: URL, fetchImpl, now });
    poller.start();
    await advance(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await advance(5000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await advance(10000);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    poller.stop();
  });

  it("stops polling after stop()", async () => {
    const fetchImpl = queuedFetch(fixture);
    const poller = new TranslocPoller({ url: URL, fetchImpl, now });
    poller.start();
    await advance(0);
    poller.stop();
    await advance(30000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(poller.isRunning).toBe(false);
  });

  it("sends configured headers and returns a live snapshot filtered to the route", async () => {
    const fetchImpl = queuedFetch(fixture);
    const poller = new TranslocPoller({ url: URL, fetchImpl, now, routeIds: [GOLD], headers: { "X-Api-Key": "k" } });
    const snap = await poller.pollOnce();
    const [calledUrl, init] = fetchImpl.mock.calls[0];
    expect(calledUrl).toBe(URL);
    expect(new Headers(init?.headers).get("X-Api-Key")).toBe("k");
    expect(snap.status).toBe("live");
    expect(snap.error).toBeNull();
    expect(snap.fetchedAt).toBe(clock);
    expect(snap.vehicles.map((v) => v.vehicleId)).toEqual(["4011001", "4011002"]);
  });

  it("serves the cached snapshot when the API returns an HTTP error", async () => {
    const poller = new TranslocPoller({ url: URL, fetchImpl: queuedFetch(fixture, 503), now });
    const first = await poller.pollOnce();
    await advance(5000);
    const second = await poller.pollOnce();
    expect(second.status).toBe("cached");
    expect(second.error).toMatch(/503/);
    expect(second.vehicles).toEqual(first.vehicles);
    expect(second.fetchedAt).toBe(first.fetchedAt);
  });

  it("serves the cache when the response body is not valid TransLoc JSON", async () => {
    const poller = new TranslocPoller({ url: URL, fetchImpl: queuedFetch(fixture, { error: "Invalid key" }), now });
    await poller.pollOnce();
    await advance(5000);
    const snap = await poller.pollOnce();
    expect(snap.status).toBe("cached");
    expect(snap.vehicles).toHaveLength(3);
    expect(snap.error).toMatch(/data/i);
  });

  it("reports 'unavailable' with no vehicles if the very first request fails", async () => {
    const poller = new TranslocPoller({ url: URL, fetchImpl: queuedFetch(new TypeError("fetch failed")), now });
    const snap = await poller.pollOnce();
    expect(snap.status).toBe("unavailable");
    expect(snap.vehicles).toEqual([]);
    expect(snap.fetchedAt).toBeNull();
    expect(snap.error).toMatch(/fetch failed/);
  });

  it("aborts a request that exceeds the timeout", async () => {
    const fetchImpl = vi.fn<FetchLike>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const poller = new TranslocPoller({ url: URL, fetchImpl, now, timeoutMs: 3000 });
    const pending = poller.pollOnce();
    await advance(3000);
    const snap = await pending;
    expect(snap.status).toBe("unavailable");
    expect(snap.error).toMatch(/timed out after 3000 ms/);
  });

  it("marks cached data as stale once it is older than maxStaleMs", async () => {
    const poller = new TranslocPoller({ url: URL, fetchImpl: queuedFetch(fixture, 500), now, maxStaleMs: 20000 });
    await poller.pollOnce();
    await advance(10000);
    expect((await poller.pollOnce()).stale).toBe(false);
    await advance(15000);
    const snap = await poller.pollOnce();
    expect(snap.status).toBe("cached");
    expect(snap.stale).toBe(true);
  });

  it("backs off exponentially on consecutive failures and resets after a success", async () => {
    const fetchImpl = queuedFetch(500, 500, 500, fixture);
    const poller = new TranslocPoller({ url: URL, fetchImpl, now, maxBackoffMs: 60000 });
    poller.start();
    await advance(0); // fail #1 -> next in 10 s
    expect(poller.nextDelayMs).toBe(10000);
    await advance(10000); // fail #2 -> next in 20 s
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(poller.nextDelayMs).toBe(20000);
    await advance(20000); // fail #3 -> next in 40 s
    expect(poller.nextDelayMs).toBe(40000);
    await advance(40000); // success -> back to 5 s
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(poller.consecutiveFailures).toBe(0);
    expect(poller.nextDelayMs).toBe(5000);
    poller.stop();
  });

  it("caps the backoff delay at maxBackoffMs", async () => {
    const poller = new TranslocPoller({ url: URL, fetchImpl: queuedFetch(500), now, maxBackoffMs: 30000 });
    poller.start();
    for (let i = 0; i < 6; i++) await advance(poller.nextDelayMs || 0);
    expect(poller.nextDelayMs).toBe(30000);
    poller.stop();
  });

  it("rate-limits manual polls to one upstream request per interval", async () => {
    const fetchImpl = queuedFetch(fixture);
    const poller = new TranslocPoller({ url: URL, fetchImpl, now });
    await poller.pollOnce();
    await advance(2000);
    const snap = await poller.pollOnce();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(snap.status).toBe("live");
    await advance(3000);
    await poller.pollOnce();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("never runs two requests at once when a response is slower than the interval", async () => {
    let release!: () => void;
    const fetchImpl = vi.fn<FetchLike>(
      () => new Promise<Response>((resolve) => (release = () => resolve(okResponse(fixture)))),
    );
    const poller = new TranslocPoller({ url: URL, fetchImpl, now, timeoutMs: 60000 });
    poller.start();
    await advance(12000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    release();
    await advance(0);
    await advance(5000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    poller.stop();
  });

  it("notifies subscribers with every new snapshot", async () => {
    const onUpdate = vi.fn();
    const poller = new TranslocPoller({ url: URL, fetchImpl: queuedFetch(fixture, 502), now, onUpdate });
    poller.start();
    await advance(0);
    await advance(5000);
    expect(onUpdate).toHaveBeenCalledTimes(2);
    expect(onUpdate.mock.calls[0][0].status).toBe("live");
    expect(onUpdate.mock.calls[1][0].status).toBe("cached");
    expect(poller.getSnapshot().status).toBe("cached");
    poller.stop();
  });
});

describe("RideSystems feed (the public UVA tracker's map feed)", () => {
  // First row is a real response captured on 2026-11-05 (Night Pilot, route 59);
  // the Gold Line (route 67) rows are sample values in the same format.
  it("parses the RideSystems GetMapVehiclePoints format", () => {
    const [night] = parseRideSystemsVehicles(rideSystems);
    expect(night).toMatchObject({ vehicleId: "2", callName: "12132", routeId: "59", lat: 38.03375, lon: -78.50848, headingDeg: 273 });
    expect(night.timestamp).toBe(1793886146000);
  });

  it("dates each report from its Seconds age when the clock is known (TimeStamp can be hours off)", () => {
    const now = 1793904233000;
    const skewed = [{ ...rideSystems[1], Seconds: 15, TimeStamp: "/Date(1793929433000-0700)/" }]; // 7 h ahead
    const [bus] = parseRideSystemsVehicles(skewed, { now });
    expect(bus.timestamp).toBe(now - 15_000);
  });

  it("converts GroundSpeed from mph to m/s", () => {
    const [night] = parseRideSystemsVehicles(rideSystems);
    expect(night.speedMps).toBeCloseTo(14.00098423911 * 0.44704, 6);
  });

  it("keeps only the Gold Line and drops buses that are off route or malformed", () => {
    const gold = parseRideSystemsVehicles(rideSystems, { routeIds: ["67"] });
    expect(gold.map((v) => v.callName)).toEqual(["12140", "12141"]);
  });

  it("detects the feed format automatically", () => {
    expect(parseVehicles(rideSystems, { routeIds: ["67"] })).toHaveLength(2);
    expect(parseVehicles(fixture, { routeIds: [GOLD] })).toHaveLength(2);
    expect(() => parseVehicles("nope")).toThrow(TranslocParseError);
  });

  it("polls a RideSystems URL with the same poller", async () => {
    const poller = new TranslocPoller({ url: URL, fetchImpl: queuedFetch(rideSystems), routeIds: ["67"] });
    const snap = await poller.pollOnce();
    expect(snap.status).toBe("live");
    expect(snap.vehicles).toHaveLength(2);
  });
});

describe("createTranslocPollerFromEnv", () => {
  it("defaults to UVA's public feed and the Gold Line when nothing is configured", () => {
    for (const env of [{}, { TRANSLOC_VEHICLES_URL: "", TRANSLOC_ROUTE_IDS: "" }]) {
      const poller = createTranslocPollerFromEnv(env)!;
      expect(poller).toBeInstanceOf(TranslocPoller);
      expect(poller.url).toBe(DEFAULT_VEHICLES_URL);
      expect(poller.routeIds).toEqual(DEFAULT_ROUTE_IDS);
    }
  });

  it("returns null when the live feed is turned off", () => {
    for (const v of ["off", "OFF", " false ", "simulated"]) {
      expect(createTranslocPollerFromEnv({ TRANSLOC_VEHICLES_URL: v })).toBeNull();
    }
  });

  it("does not apply the default route filter to a custom feed", () => {
    expect(createTranslocPollerFromEnv({ TRANSLOC_VEHICLES_URL: URL })!.routeIds).toBeUndefined();
  });

  it("builds a poller from environment variables", () => {
    const poller = createTranslocPollerFromEnv({
      TRANSLOC_VEHICLES_URL: URL,
      TRANSLOC_ROUTE_IDS: `${GOLD}, 4013971`,
      TRANSLOC_API_KEY: "secret",
      TRANSLOC_API_KEY_HEADER: "X-RapidAPI-Key",
    })!;
    expect(poller).toBeInstanceOf(TranslocPoller);
    expect(poller.url).toBe(URL);
    expect(poller.routeIds).toEqual([GOLD, "4013971"]);
    expect(poller.headers).toEqual({ "X-RapidAPI-Key": "secret" });
  });
});
