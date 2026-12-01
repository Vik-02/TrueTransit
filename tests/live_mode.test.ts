import { describe, expect, it } from "vitest";
import rideSystems from "./fixtures/ridesystems-vehicles.json";
import { parseRideSystemsVehicles } from "@/services/translocPoller";
import { serviceClock } from "@/ai/etaEngine";
import { route } from "@/lib/route";
import { LiveController, type VehicleFeedBody } from "@/lib/live/controller";

/**
 * The Gold Line is live-only: buses and ETAs come from the vehicle feed. There is no
 * simulated fallback; when the feed fails the last known buses stay until their reports
 * are 3 minutes old.
 */

const gold = parseRideSystemsVehicles(rideSystems, { routeIds: ["67"] }); // buses 12140 (parked) and 12141
const NOW = 1793886155000; // a few seconds after the fixes
const feed = (over: Partial<VehicleFeedBody> = {}): VehicleFeedBody => ({ configured: true, status: "live", stale: false, error: null, vehicles: gold, ...over });

describe("live Gold Line", () => {
  it("shows real Gold Line buses and predicts from them", () => {
    const live = new LiveController(() => NOW);
    live.ingest(feed());
    const snap = live.getSnapshot();
    expect(snap.feed.connection).toBe("live");
    expect(snap.t).toBeCloseTo(serviceClock(NOW).secondsOfDay, 0);
    expect(snap.vehicles.map((v) => v.label)).toEqual(["Bus 12140", "Bus 12141"]);
    const central = route.stops.findIndex((s) => s.name.includes("Central Grounds Garage"));
    const etas = snap.predictionsByStop[central];
    expect(etas.map((e) => e.vehicleId).sort()).toEqual(["7", "8"]);
    expect(etas.every((e) => Number.isFinite(e.etaSec) && e.etaSec >= 0)).toBe(true);
    expect(snap.feed.vehicleCount).toBe(2);
  });

  it("puts live buses on the map from their GPS positions", () => {
    const live = new LiveController(() => NOW);
    live.ingest(feed());
    expect(live.renderPositions().map((p) => p.id)).toEqual(["7", "8"]);
  });

  it("starts with no buses at all (nothing simulated)", () => {
    const live = new LiveController(() => NOW);
    expect(live.getSnapshot().feed.connection).toBe("connecting");
    expect(live.getSnapshot().vehicles).toEqual([]);
    expect(live.getSnapshot().predictionsByStop.flat()).toEqual([]);
  });

  it("shows no buses when the feed is up but no Gold Line bus reports", () => {
    const live = new LiveController(() => NOW);
    live.ingest(feed({ vehicles: [] }));
    expect(live.getSnapshot().feed.connection).toBe("live");
    expect(live.getSnapshot().vehicles).toEqual([]);
  });

  it("keeps the last known buses while reconnecting, then drops them after 3 minutes", () => {
    let now = NOW;
    const live = new LiveController(() => now);
    live.ingest(feed());
    now = NOW + 20_000;
    live.ingest(feed({ status: "unavailable", vehicles: [], error: "TransLoc HTTP 503" }));
    expect(live.getSnapshot().feed).toMatchObject({ connection: "reconnecting", lastError: "TransLoc is not responding (TransLoc HTTP 503)." });
    expect(live.getSnapshot().vehicles).toHaveLength(2);
    now = NOW + 4 * 60_000;
    live.ingest(null, { ok: false, error: "Failed to fetch" });
    expect(live.getSnapshot().vehicles).toEqual([]);
  });

  it("treats a stale or cached answer as a failure, not as fresh data", () => {
    for (const over of [{ stale: true, status: "cached" as const }, { status: "cached" as const }]) {
      const live = new LiveController(() => NOW);
      live.ingest(feed(over));
      expect(live.getSnapshot().feed.connection).toBe("reconnecting");
      expect(live.getSnapshot().vehicles).toEqual([]);
    }
  });

  it("reports a feed switched off on the server as an error right away", () => {
    const live = new LiveController(() => NOW);
    live.ingest({ configured: false });
    expect(live.getSnapshot().feed).toMatchObject({ connection: "error", disabled: true });
  });
});

describe("Gold Line runs for the network view", () => {
  it("turns TrueTransit's per-stop ETAs into one run per bus on TransLoc's stop IDs", async () => {
    const { goldRuns } = await import("@/lib/network-client");
    const snapshotLines = (await import("@/data/lines-uts.json")).default.lines as import("@/lib/lines").TransitLine[];
    const goldLine = snapshotLines.find((l) => l.id === "uts-67")!;
    const live = new LiveController(() => NOW);
    live.ingest(feed());
    const runs = goldRuns(live.getSnapshot(), goldLine);
    expect(runs.map((r) => r.key).sort()).toEqual(["uts-67:7", "uts-67:8"]);
    const ids = new Set(goldLine.stops.map((s) => s.id));
    for (const r of runs) {
      expect(r.source).toBe("truetransit");
      expect(r.calls.length).toBe(goldLine.stops.length);
      expect(r.calls.every((c) => ids.has(c.stopId) && c.at >= NOW)).toBe(true);
      expect(r.calls.map((c) => c.at)).toEqual([...r.calls.map((c) => c.at)].sort((a, b) => a - b));
    }
  });
});
