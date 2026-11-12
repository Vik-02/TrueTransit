import { CORRIDORS, LAYOVER_STOP_NAMES, expectedLayoverDeparture, route, type Corridor } from "@/lib/route";
import { simulatedCongestion, type ContextState } from "@/lib/context";
import type { RiderReport } from "@/lib/reports";
import type { GpsFix } from "@/lib/sim/engine";
import type { TelemetryFix } from "@/services/translocPoller";
import { LAYOVER_GRACE_SEC, MIN_STATIONARY_SEC } from "./detection";
import { drawScenario, simulateRun } from "./eta/dataset";
import { observe, type VehicleObservation } from "./eta/observation";
import { predictArrival, type EtaPrediction } from "./eta/predictor";
import type { GameDayRuntime } from "./eta/gameDayModel";

/**
 * ETA correction engine (Issue #2).
 *
 * One entry point from raw telemetry to rider-facing ETAs:
 *   TransLoc fixes (lat/lon/time) -> route position history -> GPS-only observation
 *   -> neural-network ETA (falls back to a formula) -> driver-break compensation + badges.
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
  // That rules out the opposite carriageway; among the rest the closest match wins.
  const plausible = candidates.filter((c) => {
    const ahead = route.forwardDistance(hintS, c.s);
    return ahead < 1500 || ahead > route.length - 30;
  });
  const nearest = plausible.length ? plausible.reduce((a, c) => (c.offsetM < a.offsetM ? c : a)) : best;
  const pick = nearest.offsetM <= best.offsetM + 25 ? nearest : best;
  return { s: route.wrap(pick.s), offsetM: pick.offsetM };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const clockFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** Seconds after local midnight and weekday (0 = Sunday) in Charlottesville for an epoch time. */
export function serviceClock(epochMs: number): { secondsOfDay: number; dayOfWeek: number } {
  const parts = Object.fromEntries(clockFormat.formatToParts(new Date(epochMs)).map((p) => [p.type, p.value]));
  const ms = epochMs % 1000;
  return {
    secondsOfDay: Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second) + (ms > 0 ? ms / 1000 : 0),
    dayOfWeek: WEEKDAYS.indexOf(parts.weekday),
  };
}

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
  gameDay?: GameDayRuntime;
  ctx?: ContextState;
  reports?: RiderReport[];
  weekend?: boolean;
  /** Observations of the other buses, for fleet-aware break timing. */
  fleet?: VehicleObservation[];
}

export interface EtaEngineOptions {
  useNeuralNet?: boolean;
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
  useNeuralNet: boolean;
  readonly maxOffRouteM: number;
  readonly historyLimit: number;
  private histories = new Map<string, GpsFix[]>();
  private dayOfWeek: number | null = null;

  constructor(opts: EtaEngineOptions = {}) {
    this.useNeuralNet = opts.useNeuralNet ?? true;
    this.maxOffRouteM = opts.maxOffRouteM ?? 75;
    this.historyLimit = opts.historyLimit ?? 60;
  }

  /** Add TransLoc fixes. Off-route positions and repeated/out-of-order timestamps are dropped. */
  ingestTelemetry(fixes: TelemetryFix[], opts: { forgetOffRoute?: boolean } = {}) {
    for (const f of fixes) {
      const history = this.histories.get(f.vehicleId) ?? [];
      const last = history[history.length - 1];
      const clock = serviceClock(f.timestamp);
      const p = projectToRoute(f.lat, f.lon, last?.s);
      if (p.offsetM > this.maxOffRouteM) {
        if (opts.forgetOffRoute) this.histories.delete(f.vehicleId);
        continue;
      }
      if (last && clock.secondsOfDay <= last.t) continue;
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
      { useNeuralNet: this.useNeuralNet, gameDay: opts.gameDay },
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

// ------------------------------------------------------------------ evaluation

export interface HeldOutResult {
  runs: number;
  samples: number;
  /** Displayed (corrected) ETA. */
  maeMin: number;
  /** Speed-distance formula (ignores breaks). */
  baselineMaeMin: number;
  /** Historical segment times + expected breaks (schedule-like). */
  historicalMaeMin: number;
}

/**
 * Score the engine on freshly simulated service windows that the model never saw
 * (use a `baseSeed` different from training). Synthetic data only.
 */
export function evaluateHeldOut({ runs, baseSeed, useNeuralNet = true }: { runs: number; baseSeed: number; useNeuralNet?: boolean }): HeldOutResult {
  const engine = new EtaEngine({ useNeuralNet });
  let n = 0;
  let err = 0;
  let errBase = 0;
  let errHist = 0;
  for (let i = 0; i < runs; i++) {
    for (const s of simulateRun(drawScenario(i, baseSeed)).samples) {
      const eta = engine.predictFor(s.obs, s.targetStop, s.now, { ctx: s.ctx, reports: s.reports, weekend: s.weekend, fleet: s.fleet });
      err += Math.abs(eta.etaSec - s.actualSec);
      errBase += Math.abs(eta.baselineSec - s.actualSec);
      errHist += Math.abs(eta.typicalSec - s.actualSec);
      n++;
    }
  }
  const mae = (e: number) => (n ? e / n / 60 : NaN);
  return { runs, samples: n, maeMin: mae(err), baselineMaeMin: mae(errBase), historicalMaeMin: mae(errHist) };
}
