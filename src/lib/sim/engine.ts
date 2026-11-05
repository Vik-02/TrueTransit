import { LAYOVER_MAX_REST_SEC, LAYOVER_MIN_REST_SEC, LAYOVER_SLOT_SEC, nextSlot, route } from "../route";
import {
  congestionSpeedFactor,
  effectiveCongestion,
  weatherSpeedFactor,
  type ContextState,
} from "../context";
import { Rng } from "./rng";

/**
 * Deterministic Gold Line shuttle simulation.
 *
 * The same engine drives the live demo map AND generates the synthetic training data
 * for the ETA model, so the model is evaluated on exactly the dynamics it is shown in the app.
 * Nothing here is real UTS vehicle data.
 */

export interface GpsFix {
  t: number;
  /** Position along the loop (m). */
  s: number;
  /** Reported instantaneous speed (m/s). */
  v: number;
}

export interface ArrivalEvent {
  vehicleId: string;
  stopIndex: number;
  t: number;
  stopped: boolean;
}

export interface Vehicle {
  id: string;
  label: string;
  s: number;
  v: number;
  mode: "moving" | "dwelling";
  dwellLeft: number;
  /** Total planned dwell for the current stop, including any extended hold. */
  dwellPlanned: number;
  dwellStop: number | null;
  /** Seconds of the current dwell that are an abnormal hold (ground truth, hidden from the predictor). */
  extendedHold: number;
  /** When the bus will leave its current layover point (ground truth), else null. */
  layoverDepartT: number | null;
  /** Extra hold queued (demo control) to apply at the next stop served. */
  pendingHold: number;
  nextStop: number;
  willStopAtNext: boolean;
  noise: number;
  /** Personal cruise-speed multiplier (driver/vehicle variation). */
  pace: number;
  fixes: GpsFix[];
  nextFixAt: number;
  dropoutUntil: number;
}

export interface SimConfig {
  seed: number;
  /** Seconds after local midnight at simulation start. */
  startTime: number;
  /** 0 = Sunday ... 6 = Saturday. */
  dayOfWeek: number;
  vehicleCount: number;
  /** Probability that any stop visit becomes an unexplained extended hold. */
  extendedStopRate: number;
  gpsIntervalSec: number;
  /** Probability per GPS fix of a feed dropout starting. */
  gpsDropoutRate: number;
  /** Simulated seconds to run before t=startTime so vehicles start in realistic states. */
  warmupSec: number;
}

export const DEFAULT_SIM_CONFIG: SimConfig = {
  seed: 20261103,
  startTime: 8 * 3600 + 5 * 60,
  dayOfWeek: 2,
  vehicleCount: 4,
  extendedStopRate: 0.004,
  gpsIntervalSec: 5,
  gpsDropoutRate: 0.002,
  warmupSec: 1800,
};

const ACCEL = 1.0;
const DECEL = 1.6;
const MAX_FIXES = 60;
/** Minimum spacing between two buses leaving the same layover point (s). Simulation assumption. */
const MIN_LAYOVER_GAP_SEC = 6 * 60;

export function isWeekend(dayOfWeek: number) {
  return dayOfWeek === 0 || dayOfWeek === 6;
}

export class SimEngine {
  t: number;
  readonly config: SimConfig;
  vehicles: Vehicle[];
  readonly arrivals: ArrivalEvent[] = [];
  /** Departures from stops (used to measure segment times without layover waits). */
  readonly departures: ArrivalEvent[] = [];
  /** Departure slots already taken at each layover point, so two buses don't leave together. */
  private layoverClaims = new Map<number, number[]>();
  private lastLayoverDeparture = new Map<number, number>();
  private rng: Rng;
  private vehicleRngs: Rng[];
  onArrival?: (e: ArrivalEvent) => void;
  /** Keep only the most recent N arrivals (app mode). 0 = keep all (training mode). */
  arrivalLimit = 0;

  constructor(config: Partial<SimConfig> = {}, ctx?: ContextState) {
    this.config = { ...DEFAULT_SIM_CONFIG, ...config };
    this.rng = new Rng(this.config.seed);
    this.t = this.config.startTime - this.config.warmupSec;
    const n = this.config.vehicleCount;
    this.vehicleRngs = Array.from({ length: n }, (_, i) => new Rng(this.config.seed * 31 + i * 7919 + 1));
    this.vehicles = Array.from({ length: n }, (_, i) => {
      const r = this.vehicleRngs[i];
      const s = route.wrap((route.length * i) / n + r.uniform(-120, 120));
      const v: Vehicle = {
        id: `GL-${String(i + 1).padStart(2, "0")}`,
        label: `Gold ${i + 1}`,
        s,
        v: 6,
        mode: "moving",
        dwellLeft: 0,
        dwellPlanned: 0,
        dwellStop: null,
        extendedHold: 0,
        pendingHold: 0,
        layoverDepartT: null,
        nextStop: route.nextStopIndex(s),
        willStopAtNext: true,
        noise: 0,
        pace: 1 + r.uniform(-0.06, 0.06),
        fixes: [],
        nextFixAt: this.config.startTime - this.config.warmupSec + r.uniform(0, this.config.gpsIntervalSec),
        dropoutUntil: -Infinity,
      };
      return v;
    });
    if (ctx) {
      this.vehicles.forEach((v, i) => this.planNextStop(v, i, ctx));
      const steps = Math.round(this.config.warmupSec / 0.5);
      for (let k = 0; k < steps; k++) this.step(0.5, ctx);
      this.arrivals.length = 0;
      this.departures.length = 0;
    }
  }

  get hour() {
    return (this.t / 3600) % 24;
  }

  get weekend() {
    return isWeekend(this.config.dayOfWeek);
  }

  private demandLambda(stopIndex: number, ctx: ContextState): number {
    const h = this.hour;
    const timeFactor = h < 7 || h > 20 ? 0.45 : h < 9 || (h > 11.5 && h < 13.5) || (h > 16 && h < 18) ? 1.25 : 0.9;
    let lambda = route.demandWeight(stopIndex) * timeFactor * (this.weekend ? 0.55 : 1);
    if (ctx.event.active && route.stops[stopIndex].name.includes("JPJ")) lambda += 4;
    if (ctx.weather.precipitationMm > 0.5) lambda *= 1.15;
    return lambda;
  }

  private planNextStop(v: Vehicle, i: number, ctx: ContextState) {
    const r = this.vehicleRngs[i];
    const lambda = this.demandLambda(v.nextStop, ctx);
    v.willStopAtNext =
      v.pendingHold > 0 || route.isLayover(v.nextStop) || r.next() < 1 - Math.exp(-lambda);
  }

  private sampleDwell(v: Vehicle, i: number, stopIndex: number, ctx: ContextState): { dwell: number; hold: number } {
    const r = this.vehicleRngs[i];
    const riders = Math.max(1, r.poisson(this.demandLambda(stopIndex, ctx) * 1.4));
    let dwell = 9 + 2.6 * riders + r.uniform(0, 5);
    let hold = 0;
    if (v.pendingHold > 0) {
      hold = v.pendingHold;
      v.pendingHold = 0;
    } else if (r.chance(this.config.extendedStopRate)) {
      hold = r.uniform(150, 480);
    }
    // Driver layover: leave on a free quarter-hour mark if one falls 4-12 min after arrival,
    // otherwise after a 5-10 min rest.
    v.layoverDepartT = null;
    if (route.isLayover(stopIndex)) {
      const claims = (this.layoverClaims.get(stopIndex) ?? []).filter((c) => c > this.t - 3600);
      let depart = nextSlot(this.t + LAYOVER_MIN_REST_SEC);
      while (claims.some((c) => Math.abs(c - depart) < 60)) depart += LAYOVER_SLOT_SEC;
      if (depart - this.t > LAYOVER_MAX_REST_SEC) depart = this.t + r.uniform(5, 10) * 60;
      // Dispatcher-style spacing: don't leave within MIN_LAYOVER_GAP_SEC of the previous bus.
      const last = this.lastLayoverDeparture.get(stopIndex) ?? -Infinity;
      depart = Math.max(depart, last + MIN_LAYOVER_GAP_SEC);
      claims.push(depart);
      this.lastLayoverDeparture.set(stopIndex, depart);
      this.layoverClaims.set(stopIndex, claims);
      dwell = Math.max(dwell, depart - this.t);
      v.layoverDepartT = depart;
    }
    dwell += hold;
    return { dwell, hold };
  }

  /** Demo control: hold this vehicle at the next stop it serves (or extend its current dwell). */
  injectExtendedStop(vehicleId: string, seconds: number) {
    const v = this.vehicles.find((x) => x.id === vehicleId);
    if (!v) return;
    if (v.mode === "dwelling") {
      v.dwellLeft += seconds;
      v.dwellPlanned += seconds;
      v.extendedHold += seconds;
    } else {
      v.pendingHold = seconds;
      v.willStopAtNext = true;
    }
  }

  step(dt: number, ctx: ContextState) {
    this.t += dt;
    this.vehicles.forEach((v, i) => this.stepVehicle(v, i, dt, ctx));
  }

  private stepVehicle(v: Vehicle, i: number, dt: number, ctx: ContextState) {
    const r = this.vehicleRngs[i];
    if (v.mode === "dwelling") {
      v.v = 0;
      v.dwellLeft -= dt;
      if (v.dwellLeft <= 0) {
        if (v.dwellStop !== null) this.recordDeparture({ vehicleId: v.id, stopIndex: v.dwellStop, t: this.t, stopped: true });
        v.mode = "moving";
        v.layoverDepartT = null;
        v.dwellStop = null;
        v.extendedHold = 0;
        v.dwellPlanned = 0;
        v.nextStop = (v.nextStop + 1) % route.stops.length;
        this.planNextStop(v, i, ctx);
      }
    } else {
      const seg = route.segmentAt(v.s);
      const congestion = effectiveCongestion(ctx, seg.corridor);
      v.noise = 0.96 * v.noise + r.normal(0, 0.025);
      // Congestion makes traffic stop-and-go: noisier, slower.
      const jitter = v.noise * (1 + 2 * congestion);
      const cruise = Math.max(
        1.2,
        seg.freeFlowMps *
          v.pace *
          congestionSpeedFactor(congestion) *
          weatherSpeedFactor(ctx.weather.precipitationMm) *
          (1 + jitter),
      );
      const stop = route.stops[v.nextStop];
      const dn = route.forwardDistance(v.s, stop.distanceAlongM);
      let target = cruise;
      if (v.willStopAtNext) target = Math.min(target, Math.sqrt(2 * DECEL * Math.max(0, dn - 1)) + 0.4);
      const dv = Math.max(-DECEL * dt, Math.min(ACCEL * dt, target - v.v));
      v.v = Math.max(0, v.v + dv);
      const move = v.v * dt;
      if (move >= dn) {
        const e: ArrivalEvent = { vehicleId: v.id, stopIndex: stop.index, t: this.t - dt + (v.v > 0 ? dn / v.v : 0), stopped: v.willStopAtNext };
        this.recordArrival(e);
        if (v.willStopAtNext) {
          v.s = stop.distanceAlongM;
          v.v = 0;
          v.mode = "dwelling";
          const { dwell, hold } = this.sampleDwell(v, i, stop.index, ctx);
          v.dwellLeft = dwell;
          v.dwellPlanned = dwell;
          v.extendedHold = hold;
          v.dwellStop = stop.index;
        } else {
          v.s = route.wrap(v.s + move);
          v.nextStop = (v.nextStop + 1) % route.stops.length;
          this.planNextStop(v, i, ctx);
        }
      } else {
        v.s = route.wrap(v.s + move);
      }
    }
    this.emitGps(v, r);
  }

  private emitGps(v: Vehicle, r: Rng) {
    if (this.t < v.nextFixAt) return;
    v.nextFixAt += this.config.gpsIntervalSec;
    if (this.t < v.dropoutUntil) return;
    if (r.chance(this.config.gpsDropoutRate)) {
      v.dropoutUntil = this.t + r.uniform(20, 90);
      return;
    }
    v.fixes.push({ t: this.t, s: v.s, v: v.v });
    if (v.fixes.length > MAX_FIXES) v.fixes.shift();
  }

  private recordDeparture(e: ArrivalEvent) {
    this.departures.push(e);
    if (this.arrivalLimit > 0 && this.departures.length > this.arrivalLimit) this.departures.shift();
  }

  private recordArrival(e: ArrivalEvent) {
    this.arrivals.push(e);
    if (this.arrivalLimit > 0 && this.arrivals.length > this.arrivalLimit) this.arrivals.shift();
    this.onArrival?.(e);
  }
}

/** Format seconds-after-midnight as a clock string, e.g. "8:12 AM". */
export function formatClock(t: number, withSeconds = false): string {
  const total = Math.floor(((t % 86400) + 86400) % 86400);
  const h24 = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const mm = String(m).padStart(2, "0");
  return `${h12}:${mm}${withSeconds ? ":" + String(s).padStart(2, "0") : ""} ${h24 < 12 ? "AM" : "PM"}`;
}

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
