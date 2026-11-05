import { describe, expect, it } from "vitest";
import { SimController, liveStartConfig } from "@/lib/sim/controller";

/** The simulation starts at the current Charlottesville date and time. */

// Wednesday 2026-11-04 14:05:08 EST (UTC-5).
const WED_AFTERNOON = Date.UTC(2026, 10, 4, 19, 5, 8);
// Saturday 2026-07-04 09:30:00 EDT (UTC-4).
const SAT_MORNING = Date.UTC(2026, 6, 4, 13, 30, 0);

describe("simulation start time", () => {
  it("maps the current moment to Charlottesville time of day and weekday", () => {
    expect(liveStartConfig(WED_AFTERNOON)).toEqual({ startTime: 14 * 3600 + 5 * 60 + 8, dayOfWeek: 3 });
    expect(liveStartConfig(SAT_MORNING)).toEqual({ startTime: 9 * 3600 + 30 * 60, dayOfWeek: 6 });
  });

  it("starts the simulation clock, weekday and predictions at the current time", () => {
    const sim = new SimController(() => WED_AFTERNOON);
    const snap = sim.getSnapshot();
    expect(snap.t).toBe(14 * 3600 + 5 * 60 + 8);
    expect(snap.dayOfWeek).toBe(3);
    const p = snap.predictionsByStop.flat()[0];
    expect(p.lastFixT).toBeLessThanOrEqual(snap.t);
    expect(p.lastFixT).toBeGreaterThan(snap.t - 60);
  });

  it("reports scheduled Gold Line service from the GTFS schedule", () => {
    // Wednesday 2:05 PM: within weekday service hours.
    expect(new SimController(() => WED_AFTERNOON).getSnapshot().service).toMatchObject({ inService: true });
    // Wednesday 11:00 PM EST: no service; next start is Thursday morning.
    const night = new SimController(() => Date.UTC(2026, 10, 5, 4, 0, 0)).getSnapshot().service;
    expect(night.inService).toBe(false);
    expect(night.next).toMatchObject({ dayOfWeek: 4, ymd: "20261105" });
  });

  it("restarts from the current time on reset", () => {
    let now = WED_AFTERNOON;
    const sim = new SimController(() => now);
    now = SAT_MORNING;
    sim.reset();
    expect(sim.getSnapshot().t).toBe(9 * 3600 + 30 * 60);
    expect(sim.getSnapshot().dayOfWeek).toBe(6);
  });
});
