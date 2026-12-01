import { CORRIDORS, LAYOVER_STOP_NAMES, expectedLayoverDeparture, route, type Corridor } from "@/lib/route";
import { simulatedCongestion, type ContextState } from "@/lib/context";
import type { RiderReport } from "@/lib/reports";
import type { GpsFix } from "@/lib/sim/engine";
import type { TelemetryFix } from "@/services/translocPoller";
import { serviceClock } from "@/lib/service-clock";
import { LAYOVER_GRACE_SEC, MIN_STATIONARY_SEC } from "./detection";
import { observe, type VehicleObservation } from "./eta/observation";
import { predictArrival, type EtaPrediction } from "./eta/predictor";

/**
 * ETA correction engine (Issue #2).
 *
 * One entry point from raw telemetry to rider-facing ETAs:
 *   TransLoc fixes (lat/lon/time) -> route position history -> GPS-only observation
 *   -> historical ETA from recorded trips (+ learned correction once it has proven itself)
 *   -> driver-break compensation + badges.
 *
 * Driver breaks: on the Gold Line's Emmet St routing, drivers break at Barracks Road
 * Shopping Center (McDonald's) and Hereford Dr @ Runk Dining Hall, leaving on a
 * quarter-hour mark 4-12 min after arriving (team field observation, not a UTS schedule).
 */

/** Accuracy target for the Alpha (mean absolute error, minutes). */
export const MAE_TARGET_MIN = 2.0;

export const BREAK_STOPS: { index: number; name: string }[] = LAYOVER_STOP_NAMES.map((name) => ({
  index: route.stops.findIndex((s) => s.name === name),
  name,
}));

// ------------------------------------------------------------------ geometry and time

const M_PER_DEG_LAT = 111_320;

/**
 * Nearest point on the route polyline. The loop runs both ways along Massie Rd and
 * Emmet St, so when `hintS` (the bus's previous position) is given, a near-equal match
 * just ahead of it wins over one on the opposite carriageway.
 */
export function projectToRoute(lat: number, lon: number, hintS?: number): { s: number; offsetM: number } {
  const kx = M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
  const candidates: { s: number; offsetM: number }[] = [];
  for (let i = 1; i < route.path.length; i++) {
    const [aLat, aLon] = route.path[i - 1];
    const [bLat, bLon] = route.path[i];
    const ax = (aLon - lon) * kx;
    const ay = (aLat - lat) * M_PER_DEG_LAT;
    const dx = (bLon - aLon) * kx;
    const dy = (bLat - aLat) * M_PER_DEG_LAT;
    const len2 = dx * dx + dy * dy;
    const u = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
    const offsetM = Math.hypot(ax + u * dx, ay + u * dy);
    candidates.push({ s: route.cum[i - 1] + u * (route.cum[i] - route.cum[i - 1]), offsetM });
  }
  const best = candidates.reduce((a, c) => (c.offsetM < a.offsetM ? c : a));
  if (hintS === undefined) return { s: route.wrap(best.s), offsetM: best.offsetM };
  // Plausible positions: up to 1.5 km ahead of the last fix, or a few metres behind (GPS noise).
  // Where the loop runs both ways along the same road (Arlington Blvd out and back, Massie Rd),
  // both carriageways match equally well, so among near-equal matches the one the bus reaches
  // first from its last position wins; otherwise it would jump to the far side of the loop.
  const aheadOf = (c: { s: number }) => {
    const a = route.forwardDistance(hintS, c.s);
    return a > route.length - 30 ? a - route.length : a;
  };
  const plausible = candidates.filter((c) => aheadOf(c) < 1500);
  const closest = plausible.length ? Math.min(...plausible.map((c) => c.offsetM)) : Infinity;
  // Moving backwards is only GPS noise, so it costs more than the same distance forwards.
  const cost = (c: { s: number }) => (aheadOf(c) >= 0 ? aheadOf(c) : -5 * aheadOf(c));
  let nearest = best;
  if (plausible.length) {
    // Pick the carriageway, then the exact best match along it.
    const branch = plausible.filter((c) => c.offsetM <= closest + 15).reduce((a, c) => (cost(c) < cost(a) ? c : a));
    const near = (c: { s: number }) => Math.min(route.forwardDistance(branch.s, c.s), route.forwardDistance(c.s, branch.s)) < 60;
    nearest = plausible.filter(near).reduce((a, c) => (c.offsetM < a.offsetM ? c : a));
  }
  const pick = nearest.offsetM <= best.offsetM + 25 ? nearest : best;
  return { s: route.wrap(pick.s), offsetM: pick.offsetM };
}

export { serviceClock };

// ------------------------------------------------------------------ driver breaks

export interface DriverBreakStatus {
  active: boolean;
  /** Rider-facing badge text, null when no break. */
  label: "Driver Break Active" | null;
  stopIndex: number | null;
  stopName: string | null;
  /** When the bus arrived at the break point (s after midnight). */
  startedT: number | null;
  expectedDepartT: number | null;
  /** Expected break length from arrival to departure (s). */
  expectedDurationSec: number;
  remainingSec: number;
  /** Still parked more than the grace period past the expected departure. */
  overdue: boolean;
}

const NO_BREAK: DriverBreakStatus = {
  active: false,
  label: null,
  stopIndex: null,
  stopName: null,
  startedT: null,
  expectedDepartT: null,
  expectedDurationSec: 0,
  remainingSec: 0,
  overdue: false,
};

/** Is this bus parked at a known break point, and when should it leave? GPS-only. */
export function detectDriverBreak(obs: VehicleObservation, now: number): DriverBreakStatus {
  const stop = obs.stationaryStop;
  const brk = BREAK_STOPS.find((b) => b.index === stop);
  if (!brk || obs.stationarySec < MIN_STATIONARY_SEC) return NO_BREAK;
  const startedT = now - obs.stationarySec;
  const expectedDepartT = expectedLayoverDeparture(startedT);
  return {
    active: true,
    label: "Driver Break Active",
    stopIndex: brk.index,
    stopName: brk.name,
    startedT,
    expectedDepartT,
    expectedDurationSec: expectedDepartT - startedT,
    remainingSec: Math.max(0, expectedDepartT - now),
    overdue: now > expectedDepartT + LAYOVER_GRACE_SEC,
  };
}

/** "Delayed +6m" once the delay rounds to 2+ minutes, else null. */
export function delayBadge(delaySec: number): string | null {
  const min = Math.round(delaySec / 60);
  return min >= 2 ? `Delayed +${min}m` : null;
}

// ------------------------------------------------------------------ engine

export interface CorrectedEta extends EtaPrediction {
  driverBreak: DriverBreakStatus;
  /** Expected break time (current + upcoming break points) included in this ETA (s). */
  breakCompensationSec: number;
  /** Badges for the UI, e.g. "Driver Break Active", "Delayed +6m". */
  badges: string[];
}

export interface PredictOptions {
  ctx?: ContextState;
  reports?: RiderReport[];
  weekend?: boolean;
  /** Observations of the other buses, for fleet-aware break timing. */
  fleet?: VehicleObservation[];
}

export interface EtaEngineOptions {
  /** Use the learned correction when one is available (default true); false shows the historical estimate. */
  useLearnedModel?: boolean;
  /** Fixes farther than this from the route are ignored (m). */
  maxOffRouteM?: number;
  /** Fixes kept per vehicle. */
  historyLimit?: number;
}

/** Neutral context when no live inputs are supplied: typical traffic for the hour, dry, no event. */
export function defaultContext(now: number, weekend: boolean): ContextState {
  const hour = (now / 3600) % 24;
  const congestion = Object.fromEntries(CORRIDORS.map(({ id }) => [id, simulatedCongestion(id, hour, weekend)])) as Record<Corridor, number>;
  return {
    traffic: { congestion, source: "simulated", demoBoost: 0 },
    weather: { precipitationMm: 0, temperatureC: 15, condition: "Clear", source: "simulated" },
    event: { active: false, name: "", venue: "", source: "simulated" },
  };
}

export class EtaEngine {
  useLearnedModel: boolean;
  readonly maxOffRouteM: number;
  readonly historyLimit: number;
  private histories = new Map<string, GpsFix[]>();
  private dayOfWeek: number | null = null;

  constructor(opts: EtaEngineOptions = {}) {
    this.useLearnedModel = opts.useLearnedModel ?? true;
    this.maxOffRouteM = opts.maxOffRouteM ?? 75;
    this.historyLimit = opts.historyLimit ?? 60;
  }

  /** Add TransLoc fixes. Off-route positions and repeated/out-of-order timestamps are dropped. */
  ingestTelemetry(fixes: TelemetryFix[]) {
    for (const f of fixes) {
      let history = this.histories.get(f.vehicleId) ?? [];
      const clock = serviceClock(f.timestamp);
      // Times are seconds after local midnight: a report hours "earlier" than the last one is a new day.
      if (history.length && history[history.length - 1].t - clock.secondsOfDay > 6 * 3600) history = [];
      const last = history[history.length - 1];
      if (last && clock.secondsOfDay <= last.t) continue;
      const p = projectToRoute(f.lat, f.lon, last?.s);
      if (p.offsetM > this.maxOffRouteM) continue;
      const v = f.speedMps ?? (last ? route.forwardDistance(last.s, p.s) / (clock.secondsOfDay - last.t) : 0);
      history.push({ t: clock.secondsOfDay, s: p.s, v });
      if (history.length > this.historyLimit) history.splice(0, history.length - this.historyLimit);
      this.histories.set(f.vehicleId, history);
      this.dayOfWeek = clock.dayOfWeek;
    }
  }

  historyLength(vehicleId: string): number {
    return this.histories.get(vehicleId)?.length ?? 0;
  }

  observations(now: number): VehicleObservation[] {
    return [...this.histories.entries()]
      .map(([id, fixes]) => observe(id, fixes, now))
      .filter((o): o is VehicleObservation => o !== null);
  }

  activeBreaks(now: number): (DriverBreakStatus & { vehicleId: string })[] {
    return this.observations(now)
      .map((o) => ({ vehicleId: o.vehicleId, ...detectDriverBreak(o, now) }))
      .filter((b) => b.active);
  }

  /** Corrected ETA of one observed bus to one stop. */
  predictFor(obs: VehicleObservation, stopIndex: number, now: number, opts: PredictOptions = {}): CorrectedEta {
    const weekend = opts.weekend ?? (this.dayOfWeek === 0 || this.dayOfWeek === 6);
    const ctx = opts.ctx ?? defaultContext(now, weekend);
    const p = predictArrival(
      { obs, targetStop: stopIndex, ctx, now, weekend, reports: opts.reports ?? [], fleet: opts.fleet },
      { useLearnedModel: this.useLearnedModel },
    );
    return correct(p, detectDriverBreak(obs, now));
  }

  /** ETAs of every tracked bus to a stop, soonest first. */
  predictStop(stopIndex: number, now: number, opts: PredictOptions = {}): CorrectedEta[] {
    const fleet = this.observations(now);
    return fleet
      .map((o) => this.predictFor(o, stopIndex, now, { fleet, ...opts }))
      .sort((a, b) => a.etaSec - b.etaSec);
  }
}

/**
 * Apply break compensation to a raw prediction: a bus on a break cannot arrive before
 * its break ends, and badges summarise the state for riders.
 */
export function correct(p: EtaPrediction, rawBreak: DriverBreakStatus): CorrectedEta {
  // Prefer the fleet-aware departure the prediction used, so the badge and the ETA agree.
  const lo = p.layover;
  const driverBreak: DriverBreakStatus =
    rawBreak.active && rawBreak.startedT !== null && lo.currentDepartT !== null && lo.currentStop === rawBreak.stopIndex
      ? { ...rawBreak, expectedDepartT: lo.currentDepartT, expectedDurationSec: lo.currentDepartT - rawBreak.startedT, remainingSec: lo.currentWaitSec }
      : rawBreak;
  const breakCompensationSec = p.boarding ? 0 : p.layover.currentWaitSec + p.layover.aheadWaitSec;
  const etaSec = p.boarding ? p.etaSec : Math.max(p.etaSec, p.layover.currentWaitSec);
  const delaySec = p.delaySec + (etaSec - p.etaSec);
  const badges: string[] = [];
  if (driverBreak.active && driverBreak.label) badges.push(driverBreak.label);
  const delayed = delayBadge(delaySec);
  if (delayed && !p.boarding) badges.push(delayed);
  return {
    ...p,
    etaSec,
    lowSec: Math.min(p.lowSec, etaSec),
    highSec: Math.max(p.highSec, etaSec),
    delaySec,
    driverBreak,
    breakCompensationSec,
    badges,
  };
}
