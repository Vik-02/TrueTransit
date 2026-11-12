import { CORRIDORS, route, type Corridor } from "../route";
import { effectiveCongestion, simulatedCongestion, type ContextState, type DataSource } from "../context";
import { ExtendedStopDetector, type StationaryEvent } from "@/ai/detection";
import { observe, type VehicleObservation } from "@/ai/eta/observation";
import { EtaEngine, type CorrectedEta } from "@/ai/etaEngine";
import { makeReport, type ReportCategory, type RiderReport } from "../reports";
import { DEFAULT_SIM_CONFIG, SimEngine, isWeekend, type ArrivalEvent, type SimConfig } from "./engine";
import { serviceClock } from "@/ai/etaEngine";
import type { TelemetryFix } from "@/services/translocPoller";
import { addDays, serviceStatus, type GoldSchedule, type ServiceStatus } from "@/lib/gtfs";
import goldSchedule from "@/data/gold-schedule.json";
import { parseGames, resolveGame, type GamePhase } from "@/lib/gameDay";
import { validateBundle, type GameDayRuntime } from "@/ai/eta/gameDayModel";
import type { GameDayConfig } from "@/services/gameDay";
import { projectToRoute } from "@/ai/etaEngine";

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
  football?: { enabled: boolean; eventName: string | null; phase: GamePhase | null; source: string | null; provenance: "recorded" | "fixture" | null; error: string | null; unsupportedVehicles: number };
  t: number;
  dayOfWeek: number;
  /** Scheduled Gold Line service at the simulated time (from the GTFS schedule). */
  service: ServiceStatus;
  /** "live": buses and ETAs come from the vehicle feed; "simulated": from the simulation. */
  mode: "live" | "simulated";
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

/** /api/vehicles response. */
export interface VehicleFeedBody {
  configured: boolean;
  status?: "live" | "cached" | "unavailable";
  stale?: boolean;
  error?: string | null;
  vehicles?: TelemetryFix[];
}

/** Live buses whose last report is older than this are ignored (s). */
const LIVE_MAX_AGE_SEC = 180;
const LIVE_POLL_MS = 5000;
const WEATHER_REFRESH_MS = 10 * 60 * 1000;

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
  weatherMode: WeatherMode = "live";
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
  /** Live mode: real Gold Line buses from the vehicle feed, through their own engine and detector. */
  mode: "live" | "simulated" = "simulated";
  private liveEta = new EtaEngine();
  private gameDayConfig: GameDayConfig | null = null;
  private offRouteVehicles = new Map<string, number>();
  private liveDetector = new ExtendedStopDetector();
  private liveObs: VehicleObservation[] = [];
  private liveLabels = new Map<string, string>();
  private liveTimer: ReturnType<typeof setInterval> | null = null;
  private weatherTimer: ReturnType<typeof setInterval> | null = null;
  private weatherRequestInFlight = false;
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
    this.weatherTimer = setInterval(() => void this.refreshWeather(), WEATHER_REFRESH_MS);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    if (this.liveTimer) clearInterval(this.liveTimer);
    if (this.weatherTimer) clearInterval(this.weatherTimer);
    this.liveTimer = null;
    this.weatherTimer = null;
    this.started = false;
  }

  reset(publish = true) {
    this.sessionId = `s${Date.now().toString(36)}`;
    this.congestionBoost = false;
    this.eventActive = false;
    this.weatherMode = "live";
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
  private async pollWeather() {
    if (this.weatherRequestInFlight) return;
    this.weatherRequestInFlight = true;
    try {
      const res = await fetch("/api/weather");
      this.liveWeather = (await res.json()) as LiveWeather;
    } catch (e) {
      this.liveWeather = { available: false, precipitationMm: 0, temperatureC: 0, condition: "", observedAt: "", error: String(e) };
    } finally {
      this.weatherRequestInFlight = false;
    }
  }

  private async refreshWeather() {
    await Promise.all([this.pollWeather(), this.pollGameDay()]);
    if (this.started) this.refresh();
  }

  private async fetchExternal() {
    await Promise.all([this.pollWeather(), this.pollGameDay()]);
    try {
      const res = await fetch("/api/traffic");
      this.googleTraffic = (await res.json()) as GoogleTraffic;
      if (this.googleTraffic.available) this.trafficMode = "google";
    } catch (e) {
      this.googleTraffic = { available: false, configured: false, error: String(e) };
    }
    const configured = await this.pollLive();
    if (configured && this.started && !this.liveTimer) this.liveTimer = setInterval(() => void this.pollLive(), LIVE_POLL_MS);
    this.publish();
  }

  /** Fetch /api/vehicles once; returns whether a vehicle feed is configured. */
  private async pollLive(): Promise<boolean> {
    try {
      const res = await fetch("/api/vehicles");
      const body = (await res.json()) as VehicleFeedBody;
      this.ingestLive(body);
      return body.configured;
    } catch (e) {
      this.ingestLive({ configured: false, error: String(e) });
      return false;
    }
  }

  /** Service-clock seconds of the real current time (live mode's clock). */
  private liveNow(): number {
    return serviceClock(this.clock()).secondsOfDay;
  }

  /** Explicit candidate configuration; the ordinary predictor remains the default. */
  ingestGameDay(config: GameDayConfig) {
    try {
      this.gameDayConfig = { ...config, games: parseGames(config.games), enabled: config.enabled && validateBundle(config.bundle) };
    } catch {
      this.gameDayConfig = { enabled: false, games: [], bundle: null, error: "Game day configuration unavailable." };
    }
    this.refresh();
  }

  private async pollGameDay() {
    try {
      const response = await fetch("/api/game-day", { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error("Game day configuration unavailable");
      this.ingestGameDay(await response.json() as GameDayConfig);
    } catch {
      this.ingestGameDay({ enabled: false, games: [], bundle: null, error: "Game day configuration unavailable; using the standard model." });
    }
  }

  private gameDayRuntime(): GameDayRuntime | undefined {
    const config = this.gameDayConfig;
    return config?.enabled && config.bundle ? { enabled: true, games: config.games, bundle: config.bundle, nowMs: this.clock() } : undefined;
  }

  /**
   * Take a vehicle-feed response. Usable Gold Line fixes switch the app to live mode;
   * an empty, stale, failed or unconfigured feed (or only old reports) falls back to the simulation.
   */
  ingestLive(body: VehicleFeedBody) {
    const vehicles = body.vehicles ?? [];
    this.vehicleFeed = { configured: body.configured, status: body.status, vehicleCount: vehicles.length, error: body.error ?? null };
    if (body.configured && body.status === "live" && !body.stale) {
      const runtime = this.gameDayRuntime();
      const gameActive = !!runtime && !!resolveGame(runtime.games, this.clock());
      if (gameActive) for (const v of vehicles) {
        if (projectToRoute(v.lat, v.lon).offsetM > this.liveEta.maxOffRouteM) this.offRouteVehicles.set(v.vehicleId, v.timestamp);
        else this.offRouteVehicles.delete(v.vehicleId);
      }
      this.liveEta.ingestTelemetry(vehicles, { forgetOffRoute: gameActive });
      for (const v of vehicles) this.liveLabels.set(v.vehicleId, `Bus ${v.callName}`);
    }
    const now = this.liveNow();
    this.liveObs = body.configured ? this.liveEta.observations(now).filter((o) => o.freshnessSec <= LIVE_MAX_AGE_SEC) : [];
    const mode = this.liveObs.length > 0 ? "live" : "simulated";
    if (mode !== this.mode) this.liveDetector.reset();
    this.mode = mode;
    this.refresh();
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
    if (this.mode === "live") return this.recomputeLive();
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

  private recomputeLive() {
    const now = this.liveNow();
    const ctx = this.context(now);
    this.liveObs = this.liveEta.observations(now).filter((o) => o.freshnessSec <= LIVE_MAX_AGE_SEC);
    this.liveDetector.update(this.liveObs, now);
    const day = serviceClock(this.clock()).dayOfWeek;
    this.liveEta.useNeuralNet = this.useNeuralNet;
    const opts = { ctx, reports: [], weekend: isWeekend(day), fleet: this.liveObs, gameDay: this.gameDayRuntime() };
    this.predictionsByStop = route.stops.map((stop) =>
      this.liveObs.map((obs) => this.liveEta.predictFor(obs, stop.index, now, opts)).sort((a, b) => a.etaSec - b.etaSec),
    );
  }

  private logPredictions() {
    if (this.mode === "live") return; // online accuracy is scored against simulated arrivals only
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
    if (this.mode === "live") return this.liveObs.map((o) => ({ id: o.vehicleId, ...route.pointAt(o.s) }));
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

  private liveVehicleViews(): VehicleView[] {
    return this.liveObs.map((o) => {
      const p = route.pointAt(o.s);
      const parked = o.stationarySec > 0;
      return {
        id: o.vehicleId,
        label: this.liveLabels.get(o.vehicleId) ?? o.vehicleId,
        lat: p.lat,
        lon: p.lon,
        heading: p.heading,
        speedMps: o.fixSpeed,
        mode: parked ? "dwelling" : "moving",
        nextStop: route.nextStopIndex(o.s),
        atStop: parked ? o.stationaryStop : null,
        obs: o,
      };
    });
  }

  // ------------------------------------------------------------------ store
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = () => this.snapshot;

  private publish() {
    const footballConfig = this.gameDayConfig;
    const activeGame = footballConfig?.enabled ? resolveGame(footballConfig.games, this.clock()) : null;
    const live = this.mode === "live";
    const t = live ? this.liveNow() : this.engine.t;
    const clock = serviceClock(this.clock());
    const detector = live ? this.liveDetector : this.detector;
    this.version++;
    this.snapshot = {
      football: { enabled: footballConfig?.enabled ?? false, eventName: activeGame?.game.name ?? null, phase: activeGame?.phase ?? null, source: activeGame?.game.source ?? null, provenance: footballConfig?.bundle?.profile.provenance ?? null, error: footballConfig?.error ?? null, unsupportedVehicles: activeGame ? [...this.offRouteVehicles.values()].filter((t) => this.clock() - t <= LIVE_MAX_AGE_SEC * 1000).length : 0 },
      t,
      dayOfWeek: live ? clock.dayOfWeek : this.engine.config.dayOfWeek,
      service: live ? serviceStatus(GOLD_SCHEDULE, clock.dayOfWeek, clock.secondsOfDay, serviceDate(this.clock())) : this.serviceNow(t),
      mode: this.mode,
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
      vehicles: live ? this.liveVehicleViews() : this.engine.vehicles.map((v, i) => {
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
      activeStationary: detector.active(),
      extendedLog: [...detector.log],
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
