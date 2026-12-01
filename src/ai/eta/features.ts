import { fleetLayoverDeparture, LAYOVER_MIN_GAP_SEC, route } from "@/lib/route";
import { effectiveCongestion, type ContextState } from "@/lib/context";
import { REPORT_TTL_SEC, REPORT_WEIGHT, type RiderReport } from "@/lib/reports";
import type { VehicleObservation } from "./observation";
import { recordedRests, segmentTimesAt, type SegmentTable } from "@/ai/history/segment-table";
import { baselineEtaSec, remainingDistance } from "./baseline";
import { getActiveModel } from "./active-model";

/**
 * Feature engineering shared by the server's continuous training (src/server/history/)
 * and in-app inference, so the model sees identical inputs everywhere.
 *
 * "Historical" travel times come from the segment table: recorded Gold Line trips,
 * starting from the published GTFS schedule (src/ai/history/segment-table.ts).
 */

export const CORE_FEATURES = [
  "remainingKm",
  "stopsBetween",
  "avgSpeed60",
  "fixSpeed",
  "routeProgress",
  "historicalTravelMin",
  "hourSin",
  "hourCos",
  "weekend",
  "stationaryMin",
  "extendedExcessMin",
  "freshnessMin",
  "atStop",
  "baselineEtaMin",
  "layoverWaitMin",
  "layoversAhead",
  "layoverWaitAheadMin",
  "typicalMin",
] as const;

/**
 * Context the server sees too, so the learned model can use it. Rider reports live only in
 * each rider's browser and campus events have no live source, so neither is a model input.
 */
export const CONTEXT_FEATURES = ["trafficAhead", "precipitation"] as const;

/** Inputs of the learned correction model. */
export const LEARNED_FEATURES: string[] = [...CORE_FEATURES, ...CONTEXT_FEATURES];

export type FeatureName = (typeof CORE_FEATURES)[number] | (typeof CONTEXT_FEATURES)[number];

export interface FeatureInputs {
  obs: VehicleObservation;
  targetStop: number;
  ctx: ContextState;
  now: number;
  weekend: boolean;
  reports: RiderReport[];
  /** GPS observations of the whole fleet (may include this bus), for fleet-aware break timing. */
  fleet?: VehicleObservation[];
  /** Segment table to use instead of the active one (training uses the table as it stood then). */
  table?: SegmentTable;
}

/** Dwell time considered normal before a stationary bus is treated as possibly held (s). */
export const NORMAL_DWELL_SEC = 75;

export { remainingDistance };

/** What the history table says for one moment: segment times and how long drivers rest at break points. */
export interface HistoryView {
  /** Seconds from arriving at stop i to arriving at stop i+1, for this time of day. */
  segs: number[];
  /**
   * Per stop: the recorded typical rest (s) at a break point when it has predicted recorded
   * departures better than the quarter-hour rule; null = use the rule.
   */
  restSec: (number | null)[];
}

/** History for a time of day, from `table` or the active model's table. */
export function historyAt(now: number, table: SegmentTable = getActiveModel().table): HistoryView {
  return { segs: segmentTimesAt(table, now), restSec: recordedRests(table) };
}

/** Expected departure from break point `stop` for a bus arriving at arrivalT. */
function breakDeparture(hist: HistoryView, stop: number, arrivalT: number, priors: number[]): number {
  const rest = hist.restSec[stop];
  if (rest === null || rest === undefined) return fleetLayoverDeparture(arrivalT, priors);
  const last = priors.length ? Math.max(...priors) : -Infinity;
  return Math.max(arrivalT + rest, last + LAYOVER_MIN_GAP_SEC);
}

/** Typical ("historical") travel time from position s to target stop, from recorded segment times. */
export function historicalTravelSec(s: number, targetStop: number, segs: number[]): number {
  const total = remainingDistance(s, targetStop);
  let pos = s;
  let left = total;
  let sec = 0;
  let guard = 0;
  while (left > 0.5 && guard++ < route.segments.length + 2) {
    const seg = route.segmentAt(pos);
    const intoSeg = route.forwardDistance(seg.startM, pos);
    const segLeft = Math.max(0.5, seg.lengthM - intoSeg);
    const take = Math.min(segLeft, left);
    sec += (take / seg.lengthM) * segs[seg.index];
    left -= take;
    pos = route.wrap(pos + take + 0.01);
  }
  return sec;
}

export interface LayoverOutlook {
  /** Layover stop the bus is resting at now, if any. */
  currentStop: number | null;
  /** Expected departure from the current layover (sim seconds), if resting. */
  currentDepartT: number | null;
  /** Remaining expected rest at the current layover (s). */
  currentWaitSec: number;
  /** Seconds past the expected departure (bus still not moving), 0 otherwise. */
  overdueSec: number;
  /** Layover points the bus will pass before the target, with expected arrival/departure. */
  ahead: { stop: number; arriveT: number; departT: number }[];
  aheadWaitSec: number;
}

/**
 * Schedule-aware layover expectations, from GPS (stationary time) plus the recorded rest at
 * each break point, or the quarter-hour rule in route.ts where that has predicted better. Used both as learned-model inputs and for the "typical" time.
 *
 * With `fleet` (GPS observations of the other Gold Line buses), departures are fleet-aware:
 * a bus that reaches a break point after another one cannot take the same quarter-hour mark
 * and leaves at least LAYOVER_MIN_GAP_SEC after it. Without it, the plain rule applies.
 */
export function layoverOutlook(
  obs: VehicleObservation,
  targetStop: number,
  now: number,
  fleet: VehicleObservation[] = [],
  hist: HistoryView = historyAt(now),
): LayoverOutlook {
  const others = fleet.filter((o) => o.vehicleId !== obs.vehicleId);
  let currentStop: number | null = null;
  let currentDepartT: number | null = null;
  let currentWaitSec = 0;
  let overdueSec = 0;
  if (obs.stationaryStop !== null && obs.stationarySec > 0 && route.isLayover(obs.stationaryStop)) {
    currentStop = obs.stationaryStop;
    const arrivedT = now - obs.stationarySec;
    currentDepartT = breakDeparture(hist, currentStop, arrivedT, priorDepartures(currentStop, arrivedT, others, now, hist));
    currentWaitSec = Math.max(0, currentDepartT - now);
    overdueSec = Math.max(0, now - currentDepartT);
  }
  const ahead: LayoverOutlook["ahead"] = [];
  let extra = currentWaitSec;
  for (const stop of route.stopsBetween(obs.s, targetStop)) {
    if (!route.isLayover(stop)) continue;
    const arriveT = now + extra + historicalTravelSec(obs.s, stop, hist.segs);
    const departT = breakDeparture(hist, stop, arriveT, priorDepartures(stop, arriveT, others, now, hist));
    ahead.push({ stop, arriveT, departT });
    extra += departT - arriveT;
  }
  return { currentStop, currentDepartT, currentWaitSec, overdueSec, ahead, aheadWaitSec: extra - currentWaitSec };
}

/** How far back a departure still matters for spacing and slot claims (s). */
const PRIOR_WINDOW_SEC = 20 * 60;

/**
 * Expected departures from break point `stop` of the other buses that get there before
 * `beforeT`: buses parked there now, buses on their way, and buses that just left.
 * Each bus's own expectation uses the plain rule (no recursion) to keep this cheap.
 */
function priorDepartures(stop: number, beforeT: number, others: VehicleObservation[], now: number, hist: HistoryView): number[] {
  const stopS = route.stops[stop].distanceAlongM;
  const out: number[] = [];
  const upcoming: { arriveT: number }[] = [];
  for (const o of others) {
    if (o.stationaryStop === stop && o.stationarySec > 0) {
      const arrivedT = now - o.stationarySec;
      if (arrivedT < beforeT) out.push(breakDeparture(hist, stop, arrivedT, []));
      continue;
    }
    const past = route.forwardDistance(stopS, o.s);
    if (past < 2500) {
      // Recently left this break point: estimate when, from distance travelled since.
      const leftT = now - historicalTravelSec(stopS + 1, route.nextStopIndex(o.s), hist.segs) + historicalTravelSec(o.s, route.nextStopIndex(o.s), hist.segs);
      if (leftT > beforeT - PRIOR_WINDOW_SEC && leftT < beforeT) out.push(leftT);
      continue;
    }
    const arriveT = now + typicalTravelSec(o, stop, now, [], hist);
    if (arriveT < beforeT) upcoming.push({ arriveT });
  }
  upcoming.sort((a, b) => a.arriveT - b.arriveT);
  for (const u of upcoming) out.push(breakDeparture(hist, stop, u.arriveT, out));
  return out.filter((d) => d > beforeT - PRIOR_WINDOW_SEC);
}

/** Typical travel time including expected layover rests: what "on time" is measured against. */
export function typicalTravelSec(
  obs: VehicleObservation,
  targetStop: number,
  now: number,
  fleet: VehicleObservation[] = [],
  hist: HistoryView = historyAt(now),
): number {
  const lo = layoverOutlook(obs, targetStop, now, fleet, hist);
  return historicalTravelSec(obs.s, targetStop, hist.segs) + lo.currentWaitSec + lo.aheadWaitSec;
}

/** Distance-weighted mean congestion along the path to the target. */
export function trafficAhead(s: number, targetStop: number, ctx: ContextState): number {
  const total = remainingDistance(s, targetStop);
  let pos = s;
  let left = total;
  let acc = 0;
  let guard = 0;
  while (left > 0.5 && guard++ < route.segments.length + 2) {
    const seg = route.segmentAt(pos);
    const segLeft = Math.max(0.5, seg.lengthM - route.forwardDistance(seg.startM, pos));
    const take = Math.min(segLeft, left);
    acc += take * effectiveCongestion(ctx, seg.corridor);
    left -= take;
    pos = route.wrap(pos + take + 0.01);
  }
  return acc / total;
}

/** Recent rider reports relevant to this vehicle's trip to the target, weighted by category and age. */
export function reportsAhead(
  obs: VehicleObservation,
  targetStop: number,
  reports: RiderReport[],
  now: number,
): { score: number; matched: RiderReport[] } {
  const covered = new Set(route.stopsBetween(obs.s, targetStop));
  covered.add(targetStop);
  if (obs.stationaryStop !== null) covered.add(obs.stationaryStop);
  const matched: RiderReport[] = [];
  let score = 0;
  for (const r of reports) {
    const age = now - r.simT;
    if (age < 0 || age > REPORT_TTL_SEC) continue;
    const relevant = r.vehicleId === obs.vehicleId || (r.stopIndex !== null && covered.has(r.stopIndex));
    if (!relevant) continue;
    matched.push(r);
    score += REPORT_WEIGHT[r.effectiveCategory] * (1 - age / REPORT_TTL_SEC);
  }
  return { score: Math.min(3, score), matched };
}

/** Inputs of the learned model, in LEARNED_FEATURES order. */
export function buildFeatures(inp: FeatureInputs): number[] {
  const { obs, targetStop, ctx, now, weekend } = inp;
  const hist = historyAt(now, inp.table);
  const remaining = remainingDistance(obs.s, targetStop);
  const lo = layoverOutlook(obs, targetStop, now, inp.fleet, hist);
  const historical = historicalTravelSec(obs.s, targetStop, hist.segs);
  // Time stationary beyond what is normal here: past the expected layover departure, or past normal dwell.
  const excessSec = lo.currentStop !== null ? lo.overdueSec : Math.max(0, obs.stationarySec - NORMAL_DWELL_SEC);
  const hour = (now / 3600) % 24;
  return [
    remaining / 1000,
    route.stopsBetween(obs.s, targetStop).length,
    obs.avgSpeed60,
    obs.fixSpeed,
    obs.s / route.length,
    historical / 60,
    Math.sin((2 * Math.PI * hour) / 24),
    Math.cos((2 * Math.PI * hour) / 24),
    weekend ? 1 : 0,
    Math.min(15, obs.stationarySec / 60),
    Math.min(15, excessSec / 60),
    Math.min(5, obs.freshnessSec / 60),
    obs.stationaryStop !== null ? 1 : 0,
    Math.min(60, baselineEtaSec(obs, targetStop) / 60),
    lo.currentWaitSec / 60,
    lo.ahead.length,
    lo.aheadWaitSec / 60,
    Math.min(90, (historical + lo.currentWaitSec + lo.aheadWaitSec) / 60),
    trafficAhead(obs.s, targetStop, ctx),
    Math.log1p(ctx.weather.precipitationMm),
  ];
}
