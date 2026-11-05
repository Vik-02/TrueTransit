import { describe, expect, it } from "vitest";
import { route } from "@/lib/route";
import type { VehicleObservation } from "@/ai/eta/observation";
import type { TelemetryFix } from "@/services/translocPoller";
import {
  BREAK_STOPS,
  EtaEngine,
  MAE_TARGET_MIN,
  delayBadge,
  detectDriverBreak,
  evaluateHeldOut,
  projectToRoute,
  serviceClock,
} from "@/ai/etaEngine";

/**
 * Issue #2: ETA correction engine for driver breaks and dwell times.
 * Driver breaks on the Gold Line (Emmet St routing) happen at Barracks Road Shopping
 * Center (McDonald's) and Hereford Dr @ Runk Dining Hall, per team field observation.
 */

const stopIdx = (needle: string) => route.stops.findIndex((s) => s.name.includes(needle));
const BARRACKS = stopIdx("Barracks Road Shopping Center");
const RUNK = stopIdx("Hereford Dr @ Runk");
const ALUMNI = stopIdx("Alumni Hall");
const sOf = (i: number) => route.stops[i].distanceAlongM;
const AT = (h: number, m = 0) => h * 3600 + m * 60;

const obs = (over: Partial<VehicleObservation>): VehicleObservation => ({
  vehicleId: "2101",
  s: 0,
  freshnessSec: 3,
  fixSpeed: 8,
  avgSpeed60: 8,
  stationarySec: 0,
  stationaryStop: null,
  lastFixT: AT(10),
  ...over,
});

const parked = (stop: number, sec: number, now: number) =>
  obs({ s: sOf(stop), fixSpeed: 0, avgSpeed60: 0, stationarySec: sec, stationaryStop: stop, lastFixT: now - 2 });

/** Wednesday 2026-11-04 at hh:mm Eastern (EST, UTC-5). */
const epoch = (h: number, m = 0, sec = 0) => Date.UTC(2026, 10, 4, h + 5, m, sec);

const fix = (vehicleId: string, s: number, ms: number, speedMps: number): TelemetryFix => {
  const p = route.pointAt(s);
  return { vehicleId, callName: vehicleId, routeId: "4013970", lat: p.lat, lon: p.lon, headingDeg: p.heading, speedMps, timestamp: ms };
};

describe("route projection and service clock", () => {
  it("projects a GPS position onto the Gold Line loop", () => {
    const stop = route.stops[ALUMNI];
    const p = projectToRoute(stop.lat, stop.lon);
    expect(Math.abs(p.s - stop.distanceAlongM)).toBeLessThan(30);
    expect(p.offsetM).toBeLessThan(30);
  });

  it("reports a large offset for positions far from the route", () => {
    expect(projectToRoute(38.0293, -78.4767).offsetM).toBeGreaterThan(1000); // Downtown Mall
  });

  it("converts epoch timestamps to Charlottesville time of day and weekday", () => {
    expect(serviceClock(epoch(14, 5, 8))).toEqual({ secondsOfDay: AT(14, 5) + 8, dayOfWeek: 3 });
    // Summer time (EDT, UTC-4) is handled too.
    expect(serviceClock(Date.UTC(2026, 6, 1, 13, 0, 0)).secondsOfDay).toBe(AT(9));
  });
});

describe("driver break detection", () => {
  it("knows the two Gold Line break points", () => {
    expect(BREAK_STOPS.map((b) => b.name)).toEqual([
      "Arlington Blvd @ Barracks Road Shopping Center",
      "Hereford Dr @ Runk Dining Hall",
    ]);
    expect(BREAK_STOPS.map((b) => b.index)).toEqual([BARRACKS, RUNK]);
  });

  it("flags a bus parked at Barracks Road as an active driver break with an expected departure", () => {
    const now = AT(10, 6);
    const b = detectDriverBreak(parked(BARRACKS, 180, now), now);
    expect(b.active).toBe(true);
    expect(b.label).toBe("Driver Break Active");
    expect(b.stopIndex).toBe(BARRACKS);
    expect(b.expectedDepartT).toBe(AT(10, 15)); // arrived 10:03 -> leaves on the 10:15 mark
    expect(b.remainingSec).toBe(9 * 60);
    expect(b.overdue).toBe(false);
  });

  it("detects breaks at Runk Dining Hall too", () => {
    const now = AT(13, 2);
    expect(detectDriverBreak(parked(RUNK, 120, now), now).active).toBe(true);
  });

  it("does not treat a long stop at an ordinary stop as a driver break", () => {
    const now = AT(10, 6);
    const b = detectDriverBreak(parked(ALUMNI, 200, now), now);
    expect(b.active).toBe(false);
    expect(b.label).toBeNull();
  });

  it("does not flag a moving bus passing a break point", () => {
    const b = detectDriverBreak(obs({ s: sOf(BARRACKS) + 5, fixSpeed: 6, avgSpeed60: 6 }), AT(10));
    expect(b.active).toBe(false);
  });

  it("marks a break as overdue when the bus stays parked well past its expected departure", () => {
    const now = AT(10, 30);
    const b = detectDriverBreak(parked(BARRACKS, 27 * 60, now), now); // arrived 10:03, expected 10:15
    expect(b.active).toBe(true);
    expect(b.overdue).toBe(true);
    expect(b.remainingSec).toBe(0);
  });

  it("expects breaks of roughly 4-12 minutes, about 8 on average", () => {
    const rests: number[] = [];
    for (let m = 0; m < 60; m++) {
      const now = AT(9, m) + 30;
      rests.push(detectDriverBreak(parked(RUNK, 30, now), now).expectedDurationSec / 60);
    }
    expect(Math.min(...rests)).toBeGreaterThanOrEqual(4);
    expect(Math.max(...rests)).toBeLessThanOrEqual(12);
    const mean = rests.reduce((a, b) => a + b, 0) / rests.length;
    expect(mean).toBeGreaterThan(7);
    expect(mean).toBeLessThan(10);
  });
});

describe("ETA compensation", () => {
  const engine = new EtaEngine();

  it("adds the remaining break time to the ETA of a bus that is on a break", () => {
    const now = AT(10, 6);
    const next = (BARRACKS + 1) % route.stops.length;
    const eta = engine.predictFor(parked(BARRACKS, 180, now), next, now);
    expect(eta.driverBreak.active).toBe(true);
    expect(eta.breakCompensationSec).toBe(9 * 60);
    expect(eta.etaSec).toBeGreaterThanOrEqual(9 * 60);
    expect(eta.etaSec).toBeGreaterThan(eta.baselineSec);
    expect(eta.badges).toContain("Driver Break Active");
  });

  it("includes an upcoming break when the trip passes a break point", () => {
    const now = AT(10, 0);
    const before = obs({ s: sOf(BARRACKS) - 400, lastFixT: now - 2 });
    const beyond = (BARRACKS + 3) % route.stops.length;
    const eta = engine.predictFor(before, beyond, now);
    expect(eta.breakCompensationSec).toBeGreaterThanOrEqual(4 * 60);
    expect(eta.etaSec).toBeGreaterThan(eta.baselineSec + 3 * 60);
  });

  it("adds no break time for an ordinary dwell at a regular stop", () => {
    const now = AT(10, 0);
    const eta = engine.predictFor(parked(ALUMNI, 40, now), (ALUMNI + 2) % route.stops.length, now);
    expect(eta.driverBreak.active).toBe(false);
    expect(eta.breakCompensationSec).toBe(0);
    expect(eta.etaSec).toBeLessThan(10 * 60);
  });

  it("formats delay badges in whole minutes", () => {
    expect(delayBadge(6 * 60)).toBe("Delayed +6m");
    expect(delayBadge(150)).toBe("Delayed +3m");
    expect(delayBadge(60)).toBeNull();
    expect(delayBadge(-200)).toBeNull();
  });

  it("falls back to the baseline formula when the neural network is disabled", () => {
    const now = AT(10, 0);
    const eta = new EtaEngine({ useNeuralNet: false }).predictFor(obs({ s: sOf(ALUMNI) - 800 }), ALUMNI, now);
    expect(eta.method).toBe("baseline-fallback");
    expect(eta.fallbackReason).toMatch(/turned off/i);
  });
});

describe("telemetry ingestion", () => {
  it("turns a TransLoc fix history into an observation with speed and stationary time", () => {
    const engine = new EtaEngine();
    const s0 = sOf(ALUMNI) - 300;
    const t0 = epoch(10);
    engine.ingestTelemetry([fix("2101", s0, t0, 8)]);
    engine.ingestTelemetry([fix("2101", s0 + 40, t0 + 5000, 8)]);
    engine.ingestTelemetry([fix("2101", s0 + 80, t0 + 10000, 8)]);
    const [o] = engine.observations(serviceClock(t0 + 12000).secondsOfDay);
    expect(o.vehicleId).toBe("2101");
    expect(o.s).toBeCloseTo(s0 + 80, -1);
    expect(o.avgSpeed60).toBeCloseTo(8, 0);
    expect(o.stationarySec).toBe(0);
    expect(o.freshnessSec).toBeCloseTo(2, 5);
  });

  it("detects a break from a parked TransLoc bus at Runk", () => {
    const engine = new EtaEngine();
    const t0 = epoch(13, 1);
    for (let k = 0; k <= 24; k++) engine.ingestTelemetry([fix("2102", sOf(RUNK), t0 + k * 5000, 0)]);
    const now = serviceClock(t0 + 120000).secondsOfDay;
    const breaks = engine.activeBreaks(now);
    expect(breaks).toHaveLength(1);
    expect(breaks[0]).toMatchObject({ vehicleId: "2102", stopIndex: RUNK, active: true });
  });

  it("ignores off-route positions and duplicate timestamps", () => {
    const engine = new EtaEngine({ maxOffRouteM: 75 });
    const t0 = epoch(10);
    engine.ingestTelemetry([fix("2101", 1000, t0, 8)]);
    engine.ingestTelemetry([fix("2101", 1000, t0, 8)]);
    engine.ingestTelemetry([{ ...fix("2101", 1000, t0 + 5000, 8), lat: 38.0293, lon: -78.4767 }]);
    expect(engine.historyLength("2101")).toBe(1);
  });

  it("predicts every tracked bus for a stop, soonest first", () => {
    const engine = new EtaEngine();
    const t0 = epoch(10);
    for (const [id, s] of [["A", 1000], ["B", 4000], ["C", 7000]] as const) {
      engine.ingestTelemetry([fix(id, s, t0, 8)]);
      engine.ingestTelemetry([fix(id, s + 40, t0 + 5000, 8)]);
    }
    const etas = engine.predictStop(ALUMNI, serviceClock(t0 + 6000).secondsOfDay);
    expect(etas).toHaveLength(3);
    expect(etas.map((e) => e.etaSec)).toEqual([...etas.map((e) => e.etaSec)].sort((a, b) => a - b));
  });
});

describe("accuracy on held-out synthetic service windows", () => {
  // The Alpha target is MAE <= 2.0 min. The trained engine reaches ~2.2-2.4 min on
  // held-out runs (see ENGINEERING_METRICS.md), so this guards the level actually
  // achieved (<= 2.5 min) rather than claiming the target; the gap is reported.
  const ACHIEVED_BOUND_MIN = 2.5;

  it("stays within the achieved accuracy bound and beats both baselines", () => {
    const r = evaluateHeldOut({ runs: 12, baseSeed: 900_001 });
    expect(r.samples).toBeGreaterThan(5000);
    expect(MAE_TARGET_MIN).toBe(2.0);
    expect(r.maeMin).toBeLessThanOrEqual(ACHIEVED_BOUND_MIN);
    expect(r.maeMin).toBeLessThan(r.historicalMaeMin);
    expect(r.maeMin).toBeLessThan(r.baselineMaeMin * 0.5);
  });

  it("uses fleet-aware break timing: a bus queued behind another at a break point waits longer", () => {
    const now = AT(10, 6);
    const first = parked(BARRACKS, 180, now); // arrived 10:03, takes the 10:15 mark
    const second = { ...parked(BARRACKS, 60, now), vehicleId: "2102" }; // arrived 10:05
    const engine = new EtaEngine();
    const next = (BARRACKS + 1) % route.stops.length;
    const alone = engine.predictFor(second, next, now);
    const queued = engine.predictFor(second, next, now, { fleet: [first, second] });
    expect(queued.driverBreak.expectedDepartT).toBeGreaterThanOrEqual(AT(10, 15) + 6 * 60);
    expect(queued.breakCompensationSec).toBeGreaterThan(alone.breakCompensationSec);
  });
});
