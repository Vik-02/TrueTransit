import { CORRIDORS, route, type Corridor } from "../route";
import { effectiveCongestion, simulatedCongestion, type ContextState, type DataSource } from "../context";
import { ExtendedStopDetector, type StationaryEvent } from "@/ai/detection";
import { observe, type VehicleObservation } from "@/ai/eta/observation";
import { EtaEngine, type CorrectedEta } from "@/ai/etaEngine";
import { makeReport, type ReportCategory, type RiderReport } from "../reports";
import { DEFAULT_SIM_CONFIG, SimEngine, isWeekend, type ArrivalEvent, type SimConfig } from "./engine";
import { serviceClock } from "@/ai/etaEngine";
import { addDays, serviceStatus, type GoldSchedule, type ServiceStatus } from "@/lib/gtfs";
import goldSchedule from "@/data/gold-schedule.json";

/** Scheduled Gold Line service (UVA static GTFS feed, imported by scripts/import-gtfs.ts). */
export const GOLD_SCHEDULE = goldSchedule as GoldSchedule;

const ymdFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
/** Calendar date (YYYYMMDD) in Charlottesville for an epoch time. */
export function serviceDate(epochMs: number): string {
  return ymdFormat.format(new Date(epochMs)).replaceAll("-", "");
}

/**
 * Browser-side controller: owns the deterministic simulation, context inputs,
 * predictions, detection and session statistics. React subscribes via
 * useSyncExternalStore; the map reads interpolated positions every frame.
 */

export type WeatherMode = "clear" | "rain" | "live";
export type TrafficMode = "simulated" | "google";

export interface LiveWeather {
  available: boolean;
  precipitationMm: number;
  temperatureC: number;
  condition: string;
  observedAt: string;
  error?: string;
}

export interface GoogleTraffic {
  available: boolean;
  configured: boolean;
  congestion?: Record<Corridor, number>;
  fetchedAt?: string;
  error?: string;
}

/** Status of the TransLoc vehicle feed (/api/vehicles). Shuttles stay simulated either way. */
export interface VehicleFeedStatus {
  configured: boolean;
  status?: "live" | "cached" | "unavailable";
  vehicleCount?: number;
  error?: string | null;
}

export interface VehicleView {
  id: string;
  label: string;
  lat: number;
  lon: number;
  heading: number;
  speedMps: number;
  mode: "moving" | "dwelling";
  nextStop: number;
  atStop: number | null;
  obs: VehicleObservation | null;
}

export interface OnlineError {
  t: number;
  horizonMin: number;
  nn: number | null;
  noCtx: number | null;
  baseline: number;
}

export interface HistoryPoint {
  t: number;
  emmet: number;
  massie: number;
  grounds: number;
  meanFreshness: number;
  highConfidencePct: number;
}

export interface Snapshot {
  t: number;
  dayOfWeek: number;
  /** Scheduled Gold Line service at the simulated time (from the GTFS schedule). */
  service: ServiceStatus;
  running: boolean;
  speed: number;
  useNeuralNet: boolean;
  congestionBoost: boolean;
  weatherMode: WeatherMode;
  eventActive: boolean;
  trafficMode: TrafficMode;
  ctx: ContextState;
  liveWeather: LiveWeather | null;
  googleTraffic: GoogleTraffic | null;
  vehicleFeed: VehicleFeedStatus | null;
  vehicles: VehicleView[];
  predictionsByStop: CorrectedEta[][];
  activeStationary: StationaryEvent[];
  extendedLog: StationaryEvent[];
  reports: RiderReport[];
  sessionId: string;
  onlineErrors: OnlineError[];
  history: HistoryPoint[];
  pendingHolds: string[];
  version: number;
}

interface LoggedPrediction {
  madeAt: number;
  lastFixT: number;
  nn: number | null;
  noCtx: number | null;
  baseline: number;
}

const STEP = 0.5;
const DEMO_CONGESTION_BOOST = 0.55;
const DEMO_HOLD_SEC = 7 * 60;
const REPORTS_KEY = "truetransit.reports.v1";

/** Simulation start matching the given moment in Charlottesville (America/New_York). */
export function liveStartConfig(epochMs: number = Date.now()): Pick<SimConfig, "startTime" | "dayOfWeek"> {
  const c = serviceClock(epochMs);
  return { startTime: Math.floor(c.secondsOfDay), dayOfWeek: c.dayOfWeek };
}

export class SimController {
  private engine!: SimEngine;
  private detector = new ExtendedStopDetector();
  /** ETA correction engine (Issue #2): neural net + driver-break compensation + badges. */
  private eta = new EtaEngine();
  private listeners = new Set<() => void>();
  private snapshot!: Snapshot;
  private raf = 0;
  private lastFrame = 0;
  private accumulator = 0;
  private lastPublish = 0;
  private prevS = new Map<string, number>();
  private predictionLog = new Map<string, LoggedPrediction[]>();
  private nextLogT = 0;
  private nextHistoryT = 0;
  private started = false;

  running = true;
  speed = 1;
  useNeuralNet = true;
  congestionBoost = false;
  weatherMode: WeatherMode = "clear";
  eventActive = false;
  trafficMode: TrafficMode = "simulated";
  liveWeather: LiveWeather | null = null;
  googleTraffic: GoogleTraffic | null = null;
  vehicleFeed: VehicleFeedStatus | null = null;
  reports: RiderReport[] = [];
  sessionId = "";
  onlineErrors: OnlineError[] = [];
  history: HistoryPoint[] = [];
  predictionsByStop: CorrectedEta[][] = [];
  observations: (VehicleObservation | null)[] = [];
  private version = 0;

  private startDay = DEFAULT_SIM_CONFIG.dayOfWeek;
  private startYmd = "";

  /** `clock` returns the current epoch ms; the simulation starts (and resets) at that moment. */
  constructor(private readonly clock: () => number = Date.now) {
    this.reset(true);
  }

  // ------------------------------------------------------------------ lifecycle
  start() {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    this.loadReports();
    this.lastFrame = performance.now();
    const loop = (now: number) => {
      const realDt = Math.min(0.25, (now - this.lastFrame) / 1000);
      this.lastFrame = now;
      if (this.running) {
        this.accumulator += realDt * this.speed;
        let steps = 0;
        while (this.accumulator >= STEP && steps < 400) {
          this.stepOnce();
          this.accumulator -= STEP;
          steps++;
        }
      }
      if (now - this.lastPublish > 250) {
        this.lastPublish = now;
        this.recompute();
        this.publish();
      }
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    void this.fetchExternal();
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.started = false;
  }

  reset(publish = true) {
    this.sessionId = `s${Date.now().toString(36)}`;
    this.congestionBoost = false;
    this.eventActive = false;
    this.weatherMode = "clear";
    this.useNeuralNet = true;
    this.speed = 1;
    this.running = true;
    const start = liveStartConfig(this.clock());
    this.startDay = start.dayOfWeek;
    this.startYmd = serviceDate(this.clock());
    this.engine = new SimEngine({ ...DEFAULT_SIM_CONFIG, ...start }, this.context(start.startTime - DEFAULT_SIM_CONFIG.warmupSec));
    this.engine.arrivalLimit = 500;
    this.engine.onArrival = (e) => this.resolveArrival(e);
    this.detector.reset();
    this.predictionLog.clear();
    this.onlineErrors = [];
    this.history = [];
    this.accumulator = 0;
    this.prevS.clear();
    this.nextLogT = this.engine.t;
    this.nextHistoryT = this.engine.t;
    this.reports = this.reports.filter((r) => r.source === "rider");
    this.recompute();
    if (publish) this.publish();
  }

  // ------------------------------------------------------------------ external context
  private async fetchExternal() {
    try {
      const res = await fetch("/api/weather");
      this.liveWeather = (await res.json()) as LiveWeather;
    } catch (e) {
      this.liveWeather = { available: false, precipitationMm: 0, temperatureC: 0, condition: "", observedAt: "", error: String(e) };
    }
    try {
      const res = await fetch("/api/traffic");
      this.googleTraffic = (await res.json()) as GoogleTraffic;
      if (this.googleTraffic.available) this.trafficMode = "google";
    } catch (e) {
      this.googleTraffic = { available: false, configured: false, error: String(e) };
    }
    try {
      const res = await fetch("/api/vehicles");
      const body = (await res.json()) as VehicleFeedStatus & { vehicles?: unknown[] };
      this.vehicleFeed = { configured: body.configured, status: body.status, vehicleCount: body.vehicles?.length, error: body.error };
    } catch (e) {
      this.vehicleFeed = { configured: false, error: String(e) };
    }
    this.publish();
  }

  context(t = this.engine?.t ?? DEFAULT_SIM_CONFIG.startTime): ContextState {
    const hour = (t / 3600) % 24;
    const weekend = isWeekend(this.startDay);
    const useGoogle = this.trafficMode === "google" && this.googleTraffic?.available && this.googleTraffic.congestion;
    const congestion = Object.fromEntries(
      CORRIDORS.map(({ id }) => [id, useGoogle ? this.googleTraffic!.congestion![id] : simulatedCongestion(id, hour, weekend)]),
    ) as Record<Corridor, number>;
    const live = this.weatherMode === "live" && this.liveWeather?.available ? this.liveWeather : null;
    const weatherSource: DataSource = live ? "open-meteo" : this.weatherMode === "rain" ? "demo-control" : "simulated";
    return {
      traffic: {
        congestion,
        source: useGoogle ? "google-routes" : "simulated",
        demoBoost: this.congestionBoost ? DEMO_CONGESTION_BOOST : 0,
      },
      weather: live
        ? { precipitationMm: live.precipitationMm, temperatureC: live.temperatureC, condition: live.condition, source: weatherSource, observedAt: live.observedAt }
        : this.weatherMode === "rain"
          ? { precipitationMm: 4, temperatureC: 11, condition: "Moderate rain", source: weatherSource }
          : { precipitationMm: 0, temperatureC: 16, condition: "Clear", source: weatherSource },
      event: {
        active: this.eventActive,
        name: "Basketball game (demo scenario)",
        venue: "John Paul Jones Arena",
        source: this.eventActive ? "demo-control" : "simulated",
      },
    };
  }

  // ------------------------------------------------------------------ simulation
  private stepOnce() {
    this.engine.vehicles.forEach((v) => this.prevS.set(v.id, v.s));
    const ctx = this.context();
    this.engine.step(STEP, ctx);
    const t = this.engine.t;
    if (t >= this.nextLogT) {
      this.nextLogT = t + 30;
      this.recompute();
      this.logPredictions();
    }
    if (t >= this.nextHistoryT) {
      this.nextHistoryT = t + 30;
      this.recordHistory(ctx);
    }
  }

  private recompute() {
    const t = this.engine.t;
    const ctx = this.context();
    this.observations = this.engine.vehicles.map((v) => observe(v.id, v.fixes, t));
    const valid = this.observations.filter((o): o is VehicleObservation => o !== null);
    this.detector.update(valid, t);
    const sessionReports = this.reports.filter((r) => r.sessionId === this.sessionId);
    this.eta.useNeuralNet = this.useNeuralNet;
    const opts = { ctx, reports: sessionReports, weekend: this.engine.weekend, fleet: valid };
    this.predictionsByStop = route.stops.map((stop) =>
      valid.map((obs) => this.eta.predictFor(obs, stop.index, t, opts)).sort((a, b) => a.etaSec - b.etaSec),
    );
  }

  private logPredictions() {
    const t = this.engine.t;
    for (const preds of this.predictionsByStop) {
      for (const p of preds) {
        if (p.boarding) continue;
        const key = `${p.vehicleId}:${p.stopIndex}`;
        const list = this.predictionLog.get(key) ?? [];
        list.push({
          madeAt: t,
          lastFixT: p.lastFixT,
          nn: p.nnContextSec,
          noCtx: p.nnNoContextSec,
          baseline: p.baselineSec,
        });
        this.predictionLog.set(key, list);
      }
    }
  }

  /** Compare logged predictions with the actual (simulated) arrival. */
  private resolveArrival(e: ArrivalEvent) {
    const key = `${e.vehicleId}:${e.stopIndex}`;
    const list = this.predictionLog.get(key);
    if (!list) return;
    for (const p of list) {
      if (p.lastFixT >= e.t) continue;
      const actual = e.t - p.madeAt;
      if (actual < 0) continue;
      this.onlineErrors.push({
        t: e.t,
        horizonMin: actual / 60,
        nn: p.nn !== null ? Math.abs(p.nn - actual) / 60 : null,
        noCtx: p.noCtx !== null ? Math.abs(p.noCtx - actual) / 60 : null,
        baseline: Math.abs(p.baseline - actual) / 60,
      });
    }
    if (this.onlineErrors.length > 6000) this.onlineErrors.splice(0, this.onlineErrors.length - 6000);
    this.predictionLog.delete(key);
  }

  private recordHistory(ctx: ContextState) {
    const all = this.predictionsByStop.flat();
    const obs = this.observations.filter((o): o is VehicleObservation => o !== null);
    this.history.push({
      t: this.engine.t,
      emmet: effectiveCongestion(ctx, "emmet"),
      massie: effectiveCongestion(ctx, "massie"),
      grounds: effectiveCongestion(ctx, "grounds"),
      meanFreshness: obs.length ? obs.reduce((a, o) => a + o.freshnessSec, 0) / obs.length : 0,
      highConfidencePct: all.length ? (all.filter((p) => p.confidence === "high").length / all.length) * 100 : 0,
    });
    if (this.history.length > 360) this.history.shift();
  }

  /** Smoothly interpolated vehicle positions for the map (called every animation frame). */
  renderPositions(): { id: string; lat: number; lon: number; heading: number }[] {
    const alpha = Math.min(1, this.accumulator / STEP);
    return this.engine.vehicles.map((v) => {
      const prev = this.prevS.get(v.id) ?? v.s;
      const s = prev + route.forwardDistance(prev, v.s) * alpha;
      const p = route.pointAt(s);
      return { id: v.id, ...p };
    });
  }

  // ------------------------------------------------------------------ controls
  setRunning(r: boolean) {
    this.running = r;
    this.publish();
  }
  setSpeed(s: number) {
    this.speed = s;
    this.publish();
  }
  setCongestion(on: boolean) {
    this.congestionBoost = on;
    this.refresh();
  }
  setWeatherMode(m: WeatherMode) {
    this.weatherMode = m;
    this.refresh();
  }
  setEvent(on: boolean) {
    this.eventActive = on;
    this.refresh();
  }
  setTrafficMode(m: TrafficMode) {
    this.trafficMode = m;
    this.refresh();
  }
  setUseNeuralNet(on: boolean) {
    this.useNeuralNet = on;
    this.refresh();
  }

  /** Demo: hold a shuttle at its next stop. Defaults to the next bus due at `stopIndex`, if given. */
  triggerExtendedStop(stopIndex?: number | null): string {
    let vehicleId = this.engine.vehicles[0].id;
    if (stopIndex !== undefined && stopIndex !== null) {
      // Prefer a bus at least two stops upstream so the hold happens before it reaches the selected stop.
      const preds = this.predictionsByStop[stopIndex] ?? [];
      // Skip buses already on a driver break, so the hold is a clearly abnormal stop.
      const driving = preds.filter((p) => !p.boarding && p.layover.currentStop === null);
      const pick = driving.find((p) => p.stopsAway >= 2) ?? driving[0] ?? preds.find((p) => !p.boarding);
      if (pick) vehicleId = pick.vehicleId;
    }
    this.engine.injectExtendedStop(vehicleId, DEMO_HOLD_SEC);
    this.refresh();
    return vehicleId;
  }

  submitReport(input: { category: ReportCategory; stopIndex: number | null; vehicleId: string | null; description: string }) {
    const report = makeReport({ ...input, simT: this.engine.t, sessionId: this.sessionId });
    this.reports = [report, ...this.reports].slice(0, 100);
    this.saveReports();
    this.refresh();
    return report;
  }

  clearReports() {
    this.reports = [];
    this.saveReports();
    this.refresh();
  }

  private refresh() {
    this.recompute();
    this.publish();
  }

  private loadReports() {
    try {
      const raw = localStorage.getItem(REPORTS_KEY);
      if (raw) this.reports = (JSON.parse(raw) as RiderReport[]).filter((r) => r && r.id && r.category);
    } catch {
      /* storage unavailable: keep in memory only */
    }
  }

  private saveReports() {
    try {
      localStorage.setItem(REPORTS_KEY, JSON.stringify(this.reports));
    } catch {
      /* ignore */
    }
  }

  /** Scheduled service at simulated time t (t may run past midnight). */
  private serviceNow(t: number): ServiceStatus {
    const days = Math.floor(t / 86400);
    return serviceStatus(GOLD_SCHEDULE, (this.startDay + days) % 7, t - days * 86400, addDays(this.startYmd, days));
  }

  // ------------------------------------------------------------------ store
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = () => this.snapshot;

  private publish() {
    const t = this.engine.t;
    this.version++;
    this.snapshot = {
      t,
      dayOfWeek: this.engine.config.dayOfWeek,
      service: this.serviceNow(t),
      running: this.running,
      speed: this.speed,
      useNeuralNet: this.useNeuralNet,
      congestionBoost: this.congestionBoost,
      weatherMode: this.weatherMode,
      eventActive: this.eventActive,
      trafficMode: this.trafficMode,
      ctx: this.context(),
      liveWeather: this.liveWeather,
      googleTraffic: this.googleTraffic,
      vehicleFeed: this.vehicleFeed,
      vehicles: this.engine.vehicles.map((v, i) => {
        const p = route.pointAt(v.s);
        return {
          id: v.id,
          label: v.label,
          lat: p.lat,
          lon: p.lon,
          heading: p.heading,
          speedMps: v.v,
          mode: v.mode,
          nextStop: v.mode === "dwelling" ? (v.nextStop + 1) % route.stops.length : v.nextStop,
          atStop: v.mode === "dwelling" ? v.dwellStop : null,
          obs: this.observations[i] ?? null,
        };
      }),
      predictionsByStop: this.predictionsByStop,
      activeStationary: this.detector.active(),
      extendedLog: [...this.detector.log],
      reports: this.reports,
      sessionId: this.sessionId,
      onlineErrors: this.onlineErrors,
      history: [...this.history],
      pendingHolds: this.engine.vehicles.filter((v) => v.pendingHold > 0).map((v) => v.id),
      version: this.version,
    };
    this.listeners.forEach((l) => l());
  }
}
