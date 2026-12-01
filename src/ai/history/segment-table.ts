import { expectedLayoverDeparture, route } from "@/lib/route";
import { serviceClock } from "@/lib/service-clock";
import scheduledPrior from "@/data/gold-segment-prior.json";
import type { StopEvent } from "./stop-events";

/**
 * Historical segment times: how long the Gold Line really takes from each stop to the next.
 *
 * Starts from UVA's published GTFS schedule (src/data/gold-segment-prior.json) and moves
 * toward the recorded arrival/departure times as they accumulate. Each estimate is a
 * recency-weighted mean that shrinks toward the level above it when data is thin:
 *
 *   overall[i]   = (K_PRIOR * schedule[i] + Σ w·x) / (K_PRIOR + Σ w)
 *   hour[h][i]   = (K_HOUR * overall[i]   + Σ w·x) / (K_HOUR  + Σ w)      (x observed in hour h)
 *
 * with w = 0.5^(age / HALF_LIFE). Segment i runs from arriving at stop i to arriving at stop
 * i+1 (dwell at i included); at driver-break stops it starts at departure, because breaks
 * are modelled separately.
 */

export const HALF_LIFE_DAYS = 21;
const K_PRIOR = 3;
const K_HOUR = 5;
/** Recorded segment times outside [MIN_FACTOR, MAX_FACTOR] × schedule are clipped (detours, GPS glitches). */
const MIN_FACTOR = 0.35;
const MAX_FACTOR = 3.5;
/** Two visits further apart than this are not one segment (missed stop or gap). */
const MAX_SEGMENT_SEC = 20 * 60;

export interface SegmentStats {
  meanSec: number[];
  /** Effective (recency-weighted) number of recorded trips behind each segment's estimate. */
  weight: number[];
}

export interface LayoverStats {
  stop: number;
  /** Recorded rests (arrival to departure) at this break point. */
  n: number;
  medianSec: number;
  /** Mean error predicting those departures with the quarter-hour rule vs the median rest (s). */
  ruleMaeSec: number | null;
  medianMaeSec: number | null;
  /** Which one the ETAs use: the recorded median once it has proven better on enough rests. */
  use: "rule" | "recorded";
}

/** Rests needed before the recorded median can replace the quarter-hour rule. */
const MIN_RESTS = 8;

export interface SegmentTable {
  /** Published schedule the table starts from. */
  schedule: number[];
  scheduleSource: string;
  overall: SegmentStats;
  /** Keyed by local hour (0-23); only hours with recorded trips. */
  byHour: Record<string, SegmentStats>;
  layovers: LayoverStats[];
  recorded: {
    stopEvents: number;
    segments: number;
    firstMs: number | null;
    lastMs: number | null;
  };
  builtAt: number;
}

export const SCHEDULE_PRIOR: { meanSec: number[]; source: string } = {
  meanSec: (scheduledPrior as { meanSec: number[] }).meanSec,
  source: (scheduledPrior as { source: string }).source,
};

/** Table with no recorded trips: the published schedule only. */
export function scheduleOnlyTable(): SegmentTable {
  return {
    schedule: [...SCHEDULE_PRIOR.meanSec],
    scheduleSource: SCHEDULE_PRIOR.source,
    overall: { meanSec: [...SCHEDULE_PRIOR.meanSec], weight: SCHEDULE_PRIOR.meanSec.map(() => 0) },
    byHour: {},
    layovers: [],
    recorded: { stopEvents: 0, segments: 0, firstMs: null, lastMs: null },
    builtAt: 0,
  };
}

/** One recorded stop-to-next-stop time. */
export interface SegmentObservation {
  segment: number;
  hour: number;
  atMs: number;
  sec: number;
}

/** Turn stop visits into segment times: consecutive visits of the same bus to stop i and i+1. */
export function segmentObservations(events: StopEvent[]): SegmentObservation[] {
  const byVehicle = new Map<string, StopEvent[]>();
  for (const e of events) (byVehicle.get(e.vehicleId) ?? byVehicle.set(e.vehicleId, []).get(e.vehicleId)!).push(e);
  const out: SegmentObservation[] = [];
  const n = route.stops.length;
  for (const list of byVehicle.values()) {
    list.sort((a, b) => a.arriveMs - b.arriveMs);
    for (let k = 1; k < list.length; k++) {
      const a = list[k - 1];
      const b = list[k];
      if (b.stop !== (a.stop + 1) % n) continue;
      const startMs = route.isLayover(a.stop) ? a.departMs : a.arriveMs;
      const sec = (b.arriveMs - startMs) / 1000;
      if (sec <= 0 || sec > MAX_SEGMENT_SEC) continue;
      out.push({ segment: a.stop, hour: Math.floor(serviceClock(a.arriveMs).secondsOfDay / 3600), atMs: a.arriveMs, sec });
    }
  }
  return out;
}

export function buildSegmentTable(events: StopEvent[], nowMs: number, schedule = SCHEDULE_PRIOR): SegmentTable {
  const prior = schedule.meanSec;
  const n = prior.length;
  const obs = segmentObservations(events);
  const weightOf = (atMs: number) => Math.pow(0.5, Math.max(0, nowMs - atMs) / (HALF_LIFE_DAYS * 86_400_000));
  const clip = (i: number, x: number) => Math.min(prior[i] * MAX_FACTOR, Math.max(prior[i] * MIN_FACTOR, x));

  const sum = new Array<number>(n).fill(0);
  const w = new Array<number>(n).fill(0);
  const hourSum = new Map<number, { sum: number[]; w: number[] }>();
  for (const o of obs) {
    const wt = weightOf(o.atMs);
    const x = clip(o.segment, o.sec);
    sum[o.segment] += wt * x;
    w[o.segment] += wt;
    const h = hourSum.get(o.hour) ?? { sum: new Array<number>(n).fill(0), w: new Array<number>(n).fill(0) };
    h.sum[o.segment] += wt * x;
    h.w[o.segment] += wt;
    hourSum.set(o.hour, h);
  }
  const overallMean = prior.map((p, i) => (K_PRIOR * p + sum[i]) / (K_PRIOR + w[i]));
  const byHour: Record<string, SegmentStats> = {};
  for (const [hour, h] of hourSum) {
    byHour[hour] = {
      meanSec: overallMean.map((m, i) => +((K_HOUR * m + h.sum[i]) / (K_HOUR + h.w[i])).toFixed(2)),
      weight: h.w.map((x) => +x.toFixed(2)),
    };
  }

  const layovers: LayoverStats[] = route.layoverStops.map((stop) => {
    const visits = events
      .filter((e) => e.stop === stop)
      .map((e) => ({ arrive: serviceClock(e.arriveMs).secondsOfDay, rest: (e.departMs - e.arriveMs) / 1000 }))
      .filter((v) => v.rest > 0 && v.rest < 30 * 60);
    const sorted = visits.map((v) => v.rest).sort((a, b) => a - b);
    const medianSec = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    const mae = (f: (v: (typeof visits)[number]) => number) =>
      visits.length ? visits.reduce((a, v) => a + Math.abs(f(v) - v.rest), 0) / visits.length : null;
    const ruleMaeSec = mae((v) => expectedLayoverDeparture(v.arrive) - v.arrive);
    const medianMaeSec = mae(() => medianSec);
    const use = visits.length >= MIN_RESTS && medianMaeSec !== null && ruleMaeSec !== null && medianMaeSec < ruleMaeSec * 0.9 ? "recorded" : "rule";
    return { stop, n: visits.length, medianSec, ruleMaeSec, medianMaeSec, use };
  });

  const times = events.map((e) => e.arriveMs);
  return {
    schedule: [...prior],
    scheduleSource: schedule.source,
    overall: { meanSec: overallMean.map((x) => +x.toFixed(2)), weight: w.map((x) => +x.toFixed(2)) },
    byHour,
    layovers,
    recorded: {
      stopEvents: events.length,
      segments: obs.length,
      firstMs: times.length ? Math.min(...times) : null,
      lastMs: times.length ? Math.max(...times) : null,
    },
    builtAt: nowMs,
  };
}

/** Per stop: recorded typical rest (s) at break points that use it, otherwise null (quarter-hour rule). */
export function recordedRests(table: SegmentTable): (number | null)[] {
  const out: (number | null)[] = route.stops.map(() => null);
  for (const l of table.layovers ?? []) if (l.use === "recorded") out[l.stop] = l.medianSec;
  return out;
}

/** Segment times for a time of day (s after local midnight): that hour's estimate, else the overall one. */
export function segmentTimesAt(table: SegmentTable, secondsOfDay: number): number[] {
  const hour = Math.floor((((secondsOfDay % 86400) + 86400) % 86400) / 3600);
  return table.byHour[hour]?.meanSec ?? table.overall.meanSec;
}

/** Light structural check for a table received over the network. */
export function isSegmentTable(x: unknown): x is SegmentTable {
  const t = x as SegmentTable;
  const n = route.stops.length;
  return (
    !!t &&
    Array.isArray(t.overall?.meanSec) &&
    t.overall.meanSec.length === n &&
    t.overall.meanSec.every((v) => Number.isFinite(v) && v > 0) &&
    typeof t.byHour === "object" &&
    Object.values(t.byHour).every((h) => Array.isArray(h.meanSec) && h.meanSec.length === n && h.meanSec.every((v) => Number.isFinite(v) && v > 0))
  );
}
