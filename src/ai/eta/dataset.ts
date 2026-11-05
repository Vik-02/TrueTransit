import { CORRIDORS, route, type Corridor } from "@/lib/route";
import { simulatedCongestion, type ContextState } from "@/lib/context";
import type { RiderReport, ReportCategory } from "@/lib/reports";
import { SimEngine, isWeekend, type ArrivalEvent } from "@/lib/sim/engine";
import { Rng } from "@/lib/sim/rng";
import { observe, type VehicleObservation } from "./observation";

/**
 * SYNTHETIC training-data generator.
 *
 * Each "run" is one independent simulated service window with its own randomly drawn
 * conditions (time of day, traffic incidents, rain, arena event, extended holds, GPS
 * dropouts, synthetic rider reports). No real UVA shuttle history is used anywhere.
 */

export interface Scenario {
  runId: number;
  seed: number;
  dayOfWeek: number;
  startTime: number;
  trafficScale: number;
  incident: { corridor: Corridor; start: number; end: number; magnitude: number } | null;
  /** Network-wide congestion episode (e.g. a crash on Emmet backing up Grounds), same channel as the demo control. */
  networkJam: { start: number; end: number; magnitude: number } | null;
  rain: { start: number; mm: number } | null;
  event: { start: number; end: number } | null;
}

export interface RawSample {
  runId: number;
  vehicleId: string;
  targetStop: number;
  now: number;
  obs: VehicleObservation;
  ctx: ContextState;
  reports: RiderReport[];
  weekend: boolean;
  /** GPS observations of every bus at the same moment (fleet-aware break timing). */
  fleet: VehicleObservation[];
  /** Ground truth: seconds until the vehicle actually reached the target stop. */
  actualSec: number;
  /** Hidden truth for slicing evaluation results only (never a model input). */
  truth: { extendedHoldActive: boolean };
}

const JPJ_STOP = route.stops.findIndex((s) => s.name.includes("JPJ (West Entrance)"));

export const SAMPLE_INTERVAL_SEC = 30;
export const SAMPLE_WINDOW_SEC = 75 * 60;
const LABEL_TAIL_SEC = 70 * 60;
const TARGETS_PER_SAMPLE = 3;

export function drawScenario(runId: number, baseSeed: number): Scenario {
  const r = new Rng(baseSeed + runId * 104729);
  const weekend = r.chance(0.22);
  const dayOfWeek = weekend ? r.pick([0, 6]) : r.int(1, 5);
  const startTime = Math.round((weekend ? r.uniform(12, 20.5) : r.uniform(6.5, 20.5)) * 3600);
  const incident = r.chance(0.35)
    ? (() => {
        const start = startTime + r.uniform(-10, 60) * 60;
        return {
          corridor: r.pick(CORRIDORS.map((c) => c.id)),
          start,
          end: start + r.uniform(10, 40) * 60,
          magnitude: r.uniform(0.2, 0.6),
        };
      })()
    : null;
  const rain = r.chance(0.3) ? { start: startTime + r.uniform(-30, 50) * 60, mm: Math.exp(r.normal(0.4, 0.9)) } : null;
  const event = r.chance(0.12)
    ? (() => {
        const start = startTime + r.uniform(-20, 50) * 60;
        return { start, end: start + r.uniform(45, 90) * 60 };
      })()
    : null;
  const networkJam = r.chance(0.2)
    ? (() => {
        const start = startTime + r.uniform(-15, 55) * 60;
        return { start, end: start + r.uniform(15, 60) * 60, magnitude: r.uniform(0.3, 0.65) };
      })()
    : null;
  return {
    runId,
    seed: baseSeed + runId * 7 + 1,
    dayOfWeek,
    startTime,
    trafficScale: r.uniform(0.6, 1.5),
    incident,
    networkJam,
    rain,
    event,
  };
}

export function scenarioContext(sc: Scenario, t: number): ContextState {
  const hour = (t / 3600) % 24;
  const weekend = isWeekend(sc.dayOfWeek);
  const congestion = Object.fromEntries(
    CORRIDORS.map(({ id }) => {
      let c = simulatedCongestion(id, hour, weekend) * sc.trafficScale;
      if (sc.incident && sc.incident.corridor === id && t >= sc.incident.start && t < sc.incident.end) {
        c += sc.incident.magnitude;
      }
      return [id, Math.min(1, c)];
    }),
  ) as Record<Corridor, number>;
  const raining = sc.rain !== null && t >= sc.rain.start;
  const eventActive = sc.event !== null && t >= sc.event.start && t < sc.event.end;
  return {
    traffic: {
      congestion,
      source: "simulated",
      demoBoost: sc.networkJam && t >= sc.networkJam.start && t < sc.networkJam.end ? sc.networkJam.magnitude : 0,
    },
    weather: {
      precipitationMm: raining ? sc.rain!.mm : 0,
      temperatureC: 15,
      condition: raining ? "Rain" : "Clear",
      source: "simulated",
    },
    event: { active: eventActive, name: "Arena event", venue: "John Paul Jones Arena", source: "simulated" },
  };
}

/** Synthetic rider reports: mostly triggered by real (simulated) problems, plus some noise. */
function maybeReports(engine: SimEngine, ctx: ContextState, r: Rng, sessionId: string): RiderReport[] {
  const out: RiderReport[] = [];
  const mk = (category: ReportCategory, stopIndex: number | null, vehicleId: string | null): RiderReport => ({
    id: `syn_${engine.t}_${out.length}`,
    category,
    effectiveCategory: category,
    categorizationNote: null,
    stopIndex,
    vehicleId,
    description: "",
    simT: engine.t,
    sessionId,
    createdAt: "",
    source: "synthetic",
  });
  for (const v of engine.vehicles) {
    if (v.mode === "dwelling" && v.extendedHold > 0 && v.dwellPlanned - v.dwellLeft > 90 && r.chance(0.25)) {
      out.push(mk(r.chance(0.7) ? "extended-stop" : "delayed", v.dwellStop, r.chance(0.5) ? v.id : null));
    }
  }
  for (const seg of route.segments) {
    const c = ctx.traffic.congestion[seg.corridor];
    if (c > 0.55 && r.chance(0.012 * c)) out.push(mk("delayed", seg.toStop, null));
  }
  if (ctx.event.active && r.chance(0.08)) out.push(mk("crowded", JPJ_STOP, null));
  if (r.chance(0.02)) {
    out.push(mk(r.pick(["delayed", "did-not-stop", "crowded", "other"] as const), r.int(0, route.stops.length - 1), null));
  }
  return out;
}

export function simulateRun(sc: Scenario, opts: { extendedStopRate?: number } = {}): {
  samples: RawSample[];
  arrivals: ArrivalEvent[];
  departures: ArrivalEvent[];
} {
  const sessionId = `run${sc.runId}`;
  const warmupSec = 1200;
  let ctx = scenarioContext(sc, sc.startTime - warmupSec);
  const engine = new SimEngine(
    {
      seed: sc.seed,
      startTime: sc.startTime,
      dayOfWeek: sc.dayOfWeek,
      vehicleCount: 4,
      extendedStopRate: opts.extendedStopRate ?? 0.025,
      warmupSec,
    },
    ctx,
  );
  const r = new Rng(sc.seed ^ 0x5bd1e995);
  const reports: RiderReport[] = [];
  const pending: Omit<RawSample, "actualSec">[] = [];
  const dt = 0.5;
  const end = sc.startTime + SAMPLE_WINDOW_SEC + LABEL_TAIL_SEC;
  let nextSample = sc.startTime;
  let nextMinute = engine.t;
  const weekend = isWeekend(sc.dayOfWeek);

  while (engine.t < end) {
    if (engine.t >= nextMinute) {
      ctx = scenarioContext(sc, engine.t);
      reports.push(...maybeReports(engine, ctx, r, sessionId));
      nextMinute += 60;
    }
    engine.step(dt, ctx);
    if (engine.t >= nextSample && engine.t < sc.startTime + SAMPLE_WINDOW_SEC) {
      nextSample += SAMPLE_INTERVAL_SEC;
      const all = engine.vehicles.map((v) => observe(v.id, v.fixes, engine.t));
      const fleet = all.filter((o): o is VehicleObservation => o !== null);
      for (const [vi, v] of engine.vehicles.entries()) {
        const obs = all[vi];
        if (!obs) continue;
        // A bus already stopped at the target shows as "Boarding" in the app; its next
        // arrival there is a full lap later, so those pairs are not ETA samples.
        const boardingAt = obs.stationarySec > 0 ? obs.stationaryStop : null;
        const targets = r
          .shuffle(route.stops.map((s) => s.index))
          .filter((i) => i !== boardingAt)
          .slice(0, TARGETS_PER_SAMPLE);
        const recent = reports.filter((x) => engine.t - x.simT <= 20 * 60);
        for (const targetStop of targets) {
          pending.push({
            runId: sc.runId,
            vehicleId: v.id,
            targetStop,
            now: engine.t,
            obs,
            ctx,
            reports: recent,
            weekend,
            fleet,
            truth: { extendedHoldActive: v.mode === "dwelling" && v.extendedHold > 0 },
          });
        }
      }
    }
  }

  // Resolve labels: first arrival of that vehicle at the target after the observation time.
  const byVehicleStop = new Map<string, number[]>();
  for (const a of engine.arrivals) {
    const k = `${a.vehicleId}:${a.stopIndex}`;
    if (!byVehicleStop.has(k)) byVehicleStop.set(k, []);
    byVehicleStop.get(k)!.push(a.t);
  }
  const samples: RawSample[] = [];
  for (const p of pending) {
    const times = byVehicleStop.get(`${p.vehicleId}:${p.targetStop}`) ?? [];
    const arrival = times.find((t) => t > p.obs.lastFixT + 0.01);
    if (arrival === undefined) continue;
    samples.push({ ...p, actualSec: Math.max(0, arrival - p.now) });
  }
  return { samples, arrivals: engine.arrivals, departures: engine.departures };
}

/** Normal boarding dwell credited at a layover stop once the rest itself is excluded (s). */
const LAYOVER_BOARDING_SEC = 20;

/**
 * Mean segment traversal time (arrival at stop i -> arrival at stop i+1) from a set of runs.
 * For layover stops the driver rest is excluded: measured from departure, plus normal boarding dwell.
 */
export function segmentHistoryFrom(runs: { arrivals: ArrivalEvent[]; departures: ArrivalEvent[] }[]): number[] {
  const sum = new Array(route.stops.length).fill(0);
  const cnt = new Array(route.stops.length).fill(0);
  for (const { arrivals, departures } of runs) {
    const last = new Map<string, ArrivalEvent>();
    for (const a of arrivals) {
      const prev = last.get(a.vehicleId);
      if (prev && (prev.stopIndex + 1) % route.stops.length === a.stopIndex) {
        let start = prev.t;
        if (route.isLayover(prev.stopIndex)) {
          const dep = departures.find((x) => x.vehicleId === a.vehicleId && x.stopIndex === prev.stopIndex && x.t >= prev.t && x.t <= a.t);
          if (!dep) {
            last.set(a.vehicleId, a);
            continue;
          }
          start = dep.t - LAYOVER_BOARDING_SEC;
        }
        sum[prev.stopIndex] += a.t - start;
        cnt[prev.stopIndex]++;
      }
      last.set(a.vehicleId, a);
    }
  }
  return sum.map((s, i) => (cnt[i] ? s / cnt[i] : route.segments[i].lengthM / 7));
}
