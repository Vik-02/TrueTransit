import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { route } from "@/lib/route";
import type { TelemetryFix } from "@/services/translocPoller";
import { StopEventDetector, ZONE_M, type StopEvent } from "@/ai/history/stop-events";
import { buildSegmentTable, SCHEDULE_PRIOR, segmentObservations, segmentTimesAt } from "@/ai/history/segment-table";
import { HistoryCollector } from "@/ai/history/collector";
import { fitModel, LEARNER_TRAIN_OPTIONS } from "@/ai/history/learner";
import { resetActiveModel } from "@/ai/eta/active-model";
import { projectToRoute } from "@/ai/etaEngine";
import { HistoryStore } from "@/server/history/store";

/**
 * Learning from recorded trips: stop arrival/departure detection, the history table,
 * labeled samples, and the continuous learner. Trips here are generated with known
 * segment times so the recorded values can be checked exactly.
 */

/** Wednesday 2026-11-04 at hh:mm Eastern (EST, UTC-5). */
const epoch = (h: number, m = 0, s = 0) => Date.UTC(2026, 10, 4, h + 5, m, s);
const N = route.stops.length;
const sOf = (i: number) => route.stops[i].distanceAlongM;
const CTX = { congestion: { emmet: 0.2, massie: 0.1, grounds: 0.1 }, precipitationMm: 0 };
const DWELL_SEC = 15;
const REST_SEC = 5 * 60;

afterEach(() => resetActiveModel());

/**
 * GPS reports every `everySec` for a bus driving the loop from stop `start` for `laps`
 * laps, where segment i takes `segSec(i)` seconds (dwell included) and driver-break stops
 * add a REST_SEC rest. Returns the reports and the true arrival time at each stop.
 */
function drive(vehicleId: string, start: number, t0: number, laps: number, segSec: (i: number) => number, everySec = 5) {
  type Leg = { t0: number; t1: number; s0: number; s1: number };
  const legs: Leg[] = [];
  const arrivals: { stop: number; t: number }[] = [];
  let t = t0;
  for (let k = 0; k < laps * N; k++) {
    const i = (start + k) % N;
    const next = (i + 1) % N;
    const dwell = DWELL_SEC + (route.isLayover(i) ? REST_SEC : 0);
    legs.push({ t0: t, t1: t + dwell * 1000, s0: sOf(i), s1: sOf(i) });
    t += dwell * 1000;
    const len = route.forwardDistance(sOf(i), sOf(next));
    const moveSec = segSec(i) - DWELL_SEC;
    legs.push({ t0: t, t1: t + moveSec * 1000, s0: sOf(i), s1: sOf(i) + len });
    t += moveSec * 1000;
    // Arrival = entering the stop's zone, ZONE_M before the stop at this leg's speed.
    arrivals.push({ stop: next, t: t - (ZONE_M / (len / moveSec)) * 1000 });
  }
  const fixes: TelemetryFix[] = [];
  for (const leg of legs) {
    for (let at = Math.ceil(leg.t0 / (everySec * 1000)) * everySec * 1000; at < leg.t1; at += everySec * 1000) {
      const f = (at - leg.t0) / (leg.t1 - leg.t0);
      const s = route.wrap(leg.s0 + f * (leg.s1 - leg.s0));
      const p = route.pointAt(s);
      const moving = leg.s1 !== leg.s0;
      fixes.push({ vehicleId, callName: vehicleId, routeId: "67", lat: p.lat, lon: p.lon, headingDeg: p.heading, speedMps: moving ? (leg.s1 - leg.s0) / ((leg.t1 - leg.t0) / 1000) : 0, timestamp: at });
    }
  }
  return { fixes, arrivals, endMs: t };
}

function record(buses: ReturnType<typeof drive>[]) {
  const collector = new HistoryCollector();
  const all = buses.flatMap((b) => b.fixes).sort((a, b) => a.timestamp - b.timestamp);
  const events: StopEvent[] = [];
  const samples = [];
  // One "poll" per 5 s, like the server.
  for (let i = 0; i < all.length; ) {
    const tick = all[i].timestamp;
    const batch: TelemetryFix[] = [];
    while (i < all.length && all[i].timestamp <= tick + 4999) batch.push(all[i++]);
    const r = collector.ingest(batch, tick + 1000, CTX);
    events.push(...r.events);
    samples.push(...r.samples);
  }
  return { events, samples };
}

describe("stop arrival and departure detection", () => {
  it("records when a bus enters and leaves a stop, interpolating between reports", () => {
    const d = new StopEventDetector();
    const stop = 5;
    const p = sOf(stop);
    const t0 = epoch(9);
    d.push("A", t0, p - 100);
    d.push("A", t0 + 10_000, p); // 100 m in 10 s: entered the zone 70 m in, at 7 s
    d.push("A", t0 + 40_000, p); // dwell
    const { events } = d.push("A", t0 + 50_000, p + 100); // left the zone 30 m in, at 43 s
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ vehicleId: "A", stop });
    expect(events[0].arriveMs).toBe(t0 + 7_000);
    expect(events[0].departMs).toBe(t0 + 43_000);
  });

  it("records a stop passed between two reports without a report inside its zone", () => {
    const d = new StopEventDetector();
    const p = sOf(10);
    d.push("A", epoch(9), p - 60);
    const { events } = d.push("A", epoch(9, 0, 12), p + 60);
    expect(events.map((e) => e.stop)).toEqual([10]);
    expect(events[0].departMs - events[0].arriveMs).toBe(6_000);
  });

  it("drops a visit across a data gap instead of guessing", () => {
    const d = new StopEventDetector();
    const p = sOf(10);
    d.push("A", epoch(9), p - 60);
    const r = d.push("A", epoch(9, 5), p + 60);
    expect(r.gap).toBe(true);
    expect(r.events).toHaveLength(0);
  });

  it("ignores small GPS jitter backwards", () => {
    const d = new StopEventDetector();
    const p = sOf(10);
    d.push("A", epoch(9), p - 100);
    d.push("A", epoch(9, 0, 5), p - 10);
    d.push("A", epoch(9, 0, 10), p - 20); // 10 m backwards
    const { events } = d.push("A", epoch(9, 0, 20), p + 80);
    expect(events.map((e) => e.stop)).toEqual([10]);
  });
});

describe("history table", () => {
  it("is the published schedule before anything is recorded", () => {
    const t = buildSegmentTable([], epoch(12));
    expect(t.overall.meanSec).toEqual(SCHEDULE_PRIOR.meanSec.map((x) => +x.toFixed(2)));
    expect(t.recorded.segments).toBe(0);
    expect(segmentTimesAt(t, 9 * 3600)).toEqual(t.overall.meanSec);
  });

  it("moves toward recorded segment times as trips accumulate, per hour of day", () => {
    const slow = (i: number) => SCHEDULE_PRIOR.meanSec[i] * 1.4;
    const bus = drive("A", 0, epoch(8), 9, slow);
    const events: StopEvent[] = [];
    const d = new StopEventDetector();
    // GPS positions projected onto the route the way the server does it.
    let prevS: number | null = null;
    for (const f of bus.fixes) {
      const p: number = projectToRoute(f.lat, f.lon, prevS ?? undefined).s;
      prevS = p;
      events.push(...d.push("A", f.timestamp, p).events);
    }
    const obs = segmentObservations(events);
    expect(obs.length).toBeGreaterThan(8 * N);
    // Arrival is zone entry, so one segment can be off by the difference in approach speeds,
    // but over a whole lap those cancel and the recorded loop matches the driven one.
    // Break segments start when the bus leaves the zone, so they also exclude the dwell (~25 s shorter).
    for (const o of obs) expect(Math.abs(o.sec - slow(o.segment))).toBeLessThan(route.isLayover(o.segment) ? 40 : 25);
    const lap = obs.slice(0, N);
    expect(new Set(lap.map((o) => o.segment)).size).toBe(N);
    const loop = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    const breakDwell = route.layoverStops.length * DWELL_SEC;
    expect(Math.abs(loop(lap.map((o) => o.sec)) - (loop(route.stops.map((_, i) => slow(i))) - breakDwell))).toBeLessThan(80);

    const table = buildSegmentTable(events, bus.endMs);
    // 9 laps at 1.4× the schedule, shrunk toward the schedule (worth 3 trips).
    expect(loop(table.overall.meanSec)).toBeGreaterThan(loop(SCHEDULE_PRIOR.meanSec) * 1.2);
    expect(Object.keys(table.byHour).length).toBeGreaterThanOrEqual(2);
    // Break departures: recorded rests are a steady 5 min (+ driving through the 60 m stop zone),
    // which predicts departures far better than the quarter-hour rule.
    expect(table.layovers.every((l) => l.n > 0 && Math.abs(l.medianSec - REST_SEC - DWELL_SEC) < 35)).toBe(true);
    expect(table.layovers.every((l) => l.use === "recorded")).toBe(true);
  });

  it("weights recent trips more than old ones", () => {
    const DAY = 86_400_000;
    const slow = detect(drive("B", 0, epoch(8), 2, (i) => SCHEDULE_PRIOR.meanSec[i] * 1.3));
    const fast = detect(drive("A", 0, epoch(8), 2, (i) => SCHEDULE_PRIOR.meanSec[i] * 0.8));
    const aged = fast.map((e) => ({ ...e, arriveMs: e.arriveMs - 60 * DAY, departMs: e.departMs - 60 * DAY }));
    const now = epoch(12);
    const loop = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    const sameAge = loop(buildSegmentTable([...fast, ...slow], now).overall.meanSec);
    const fastIsOld = loop(buildSegmentTable([...aged, ...slow], now).overall.meanSec);
    expect(fastIsOld).toBeGreaterThan(sameAge + 60);
  });
});

function detect(bus: ReturnType<typeof drive>): StopEvent[] {
  const d = new StopEventDetector();
  const out: StopEvent[] = [];
  let prev: number | null = null;
  for (const f of bus.fixes) {
    prev = projectToRoute(f.lat, f.lon, prev ?? undefined).s;
    out.push(...d.push(f.vehicleId, f.timestamp, prev).events);
  }
  return out;
}

describe("collector", () => {
  it("records stop events and labels samples with the real travel time", () => {
    const bus = drive("A", 0, epoch(8), 2, (i) => SCHEDULE_PRIOR.meanSec[i] * 1.2);
    const { events, samples } = record([bus]);
    expect(events.length).toBeGreaterThan(N);
    expect(samples.length).toBeGreaterThan(50);
    for (const s of samples.slice(0, 60)) {
      // First true arrival at the target after the sample was taken.
      const truth = bus.arrivals.find((a) => a.stop === s.targetStop && a.t > s.tMs)!;
      expect(Math.abs(s.tMs + s.actualSec * 1000 - truth.t) / 1000).toBeLessThan(2);
      expect(s.obs.vehicleId).toBe("A");
    }
  });

  it("drops open samples when a bus's reports stop for a while", () => {
    const bus = drive("A", 0, epoch(8), 1, (i) => SCHEDULE_PRIOR.meanSec[i]);
    const collector = new HistoryCollector();
    const firstHalf = bus.fixes.filter((f) => f.timestamp < epoch(8, 6));
    for (const f of firstHalf) collector.ingest([f], f.timestamp + 500, CTX);
    expect(collector.openSamples).toBeGreaterThan(0);
    const later = bus.fixes.find((f) => f.timestamp > epoch(8, 12))!;
    collector.ingest([later], later.timestamp + 500, CTX);
    // Only samples opened after the gap remain.
    expect(collector.openSamples).toBeLessThanOrEqual(5);
  });
});

describe("continuous learner", () => {
  const fast = { ...LEARNER_TRAIN_OPTIONS, epochs: 8, patience: 4 };

  it("waits for enough recorded arrivals before scoring", async () => {
    const { bundle } = await fitModel({ events: [], samples: [], previous: null, nowMs: epoch(12), version: 1, options: fast });
    expect(bundle.residual).toBeNull();
    expect(bundle.metrics?.note).toMatch(/Collecting/);
    expect(bundle.table.recorded.segments).toBe(0);
  });

  it("learns that the real buses run slower than the schedule, and scores it on held-out trips", async () => {
    const slow = (i: number) => SCHEDULE_PRIOR.meanSec[i] * 1.35;
    const buses = [0, 7, 14, 21].map((start, k) => drive(`B${k}`, start, epoch(7), 5, slow));
    const { events, samples } = record(buses);
    expect(samples.length).toBeGreaterThan(400);
    const { bundle, candidate } = await fitModel({ events, samples, previous: null, nowMs: Math.max(...buses.map((b) => b.endMs)), version: 3, options: fast });
    const sc = bundle.metrics!.scores;
    expect(bundle.version).toBe(3);
    expect(sc.historical!.n).toBeGreaterThan(50);
    // History recorded from real trips beats the published schedule on later trips.
    expect(sc.historical!.maeMin).toBeLessThan(sc.schedule!.maeMin * 0.6);
    expect(bundle.calibration?.length).toBeGreaterThan(0);
    // The learned correction is trained and kept for warm starts; it is shown only if it beats history.
    expect(candidate).not.toBeNull();
    if (bundle.residual) expect(sc.learned!.maeMin).toBeLessThan(sc.historical!.maeMin);
    else expect(bundle.metrics!.shown).toBe("historical");

    // Next round continues from the previous network.
    const again = await fitModel({ events, samples, previous: candidate, nowMs: Math.max(...buses.map((b) => b.endMs)) + 600_000, version: 4, options: fast });
    expect(again.candidate?.training.warmStart).toBe(true);
  }, 120_000);
});

describe("history store", () => {
  it("appends records to disk and reloads them", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tt-history-"));
    try {
      const store = new HistoryStore(dir);
      await store.load();
      const now = Date.now();
      store.addEvents([{ vehicleId: "A", stop: 3, arriveMs: now - 60_000, departMs: now - 50_000 }]);
      await store.flush();
      const again = new HistoryStore(dir);
      await again.load();
      expect(again.events).toEqual([{ vehicleId: "A", stop: 3, arriveMs: now - 60_000, departMs: now - 50_000 }]);
      expect(again.samples).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
