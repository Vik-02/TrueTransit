import { describe, expect, it } from "vitest";
import rideSystems from "./fixtures/ridesystems-vehicles.json";
import { parseRideSystemsVehicles } from "@/services/translocPoller";
import { serviceClock } from "@/ai/etaEngine";
import { route } from "@/lib/route";
import { SimController, type VehicleFeedBody } from "@/lib/sim/controller";

/**
 * Live mode: when the vehicle feed reports Gold Line buses, the app shows them and
 * predicts from them (same ETA engine); otherwise it falls back to the simulation.
 */

const gold = parseRideSystemsVehicles(rideSystems, { routeIds: ["67"] }); // buses 12140 (parked) and 12141
const NOW = 1793886155000; // a few seconds after the fixes
const feed = (over: Partial<VehicleFeedBody> = {}): VehicleFeedBody => ({ configured: true, status: "live", stale: false, error: null, vehicles: gold, ...over });

describe("live mode", () => {
  it("shows real Gold Line buses and predicts from them", () => {
    const sim = new SimController(() => NOW);
    sim.ingestLive(feed());
    const snap = sim.getSnapshot();
    expect(snap.mode).toBe("live");
    expect(snap.t).toBeCloseTo(serviceClock(NOW).secondsOfDay, 0);
    expect(snap.vehicles.map((v) => v.label)).toEqual(["Bus 12140", "Bus 12141"]);
    const central = route.stops.findIndex((s) => s.name.includes("Central Grounds Garage"));
    const etas = snap.predictionsByStop[central];
    expect(etas.map((e) => e.vehicleId).sort()).toEqual(["7", "8"]);
    expect(etas.every((e) => Number.isFinite(e.etaSec) && e.etaSec >= 0)).toBe(true);
    expect(snap.vehicleFeed).toMatchObject({ configured: true, status: "live", vehicleCount: 2 });
  });

  it("puts live buses on the map from their GPS positions", () => {
    const sim = new SimController(() => NOW);
    sim.ingestLive(feed());
    const ids = sim.renderPositions().map((p) => p.id);
    expect(ids).toEqual(["7", "8"]);
  });

  it("falls back to the simulation when no Gold Line bus is reporting", () => {
    const sim = new SimController(() => NOW);
    sim.ingestLive(feed({ vehicles: [] }));
    expect(sim.getSnapshot().mode).toBe("simulated");
    expect(sim.getSnapshot().vehicles).toHaveLength(4);
  });

  it("falls back when the feed is stale, unavailable or not configured", () => {
    const cases: Partial<VehicleFeedBody>[] = [{ stale: true, status: "cached" }, { status: "unavailable" }, { configured: false }];
    for (const over of cases) {
      const sim = new SimController(() => NOW);
      sim.ingestLive(feed(over));
      expect(sim.getSnapshot().mode).toBe("simulated");
    }
  });

  it("drops buses whose last report is more than 3 minutes old", () => {
    let now = NOW;
    const sim = new SimController(() => now);
    sim.ingestLive(feed());
    expect(sim.getSnapshot().mode).toBe("live");
    now = NOW + 4 * 60_000;
    sim.ingestLive(feed({ vehicles: [] }));
    expect(sim.getSnapshot().mode).toBe("simulated");
  });
});
