import { CORRIDORS, route, type Corridor } from "../route";
import { effectiveCongestion, simulatedCongestion, type ContextState, type DataSource } from "../context";
import { ExtendedStopDetector, type StationaryEvent } from "@/ai/detection";
import type { VehicleObservation } from "@/ai/eta/observation";
import { EtaEngine, serviceClock, type CorrectedEta } from "@/ai/etaEngine";
import { getActiveModel, setActiveModel, type EtaModelBundle } from "@/ai/eta/active-model";
import type { HistoryStatus } from "@/server/history/service";
import { makeReport, type ReportCategory, type RiderReport } from "../reports";
import type { TelemetryFix } from "@/services/translocPoller";
import { serviceStatus, type GoldSchedule, type ServiceStatus } from "@/lib/gtfs";
import goldSchedule from "@/data/gold-schedule.json";
import { INITIAL_FEED_STATE, classifyFeedBody, nextFeedState, type FeedState, type PollOutcome, type VehicleFeedBody } from "./feed-state";

export type { FeedState, VehicleFeedBody };

/** Scheduled Gold Line service (UVA static GTFS feed, imported by scripts/import-gtfs.ts). */
export const GOLD_SCHEDULE = goldSchedule as GoldSchedule;

const ymdFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
/** Calendar date (YYYYMMDD) in Charlottesville for an epoch time. */
export function serviceDate(epochMs: number): string {
  return ymdFormat.format(new Date(epochMs)).replaceAll("-", "");
}

/**
 * Browser-side controller for the Gold Line: polls the live vehicle feed (reconnecting
 * on failure, see feed-state.ts), runs the ETA engine and extended-stop detection on the
 * real buses, and keeps context inputs and rider reports. There is no simulated fallback.
 * React subscribes via useSyncExternalStore; the map reads positions every frame.
 */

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

export interface HistoryPoint {
  t: number;
  emmet: number;
  massie: number;
  grounds: number;
  meanFreshness: number;
  highConfidencePct: number;
}

/** The learned model in use and the server's recording status (from /api/eta-model). */
export interface ModelInfo {
  bundle: EtaModelBundle;
  /** Null until the server has answered. */
  status: HistoryStatus | null;
  fetchedAt: number | null;
  error: string | null;
}

export interface Snapshot {
  /** When this snapshot was taken (epoch ms). */
  at: number;
  /** Charlottesville time of day (s after midnight). */
  t: number;
  dayOfWeek: number;
  /** Scheduled Gold Line service right now (from the GTFS schedule). */
  service: ServiceStatus;
  /** Vehicle feed connection. */
  feed: FeedState;
  ctx: ContextState;
  liveWeather: LiveWeather | null;
  googleTraffic: GoogleTraffic | null;
  vehicles: VehicleView[];
  predictionsByStop: CorrectedEta[][];
  activeStationary: StationaryEvent[];
  extendedLog: StationaryEvent[];
  reports: RiderReport[];
  sessionId: string;
  history: HistoryPoint[];
  model: ModelInfo;
  version: number;
}

/** Buses whose last report is older than this are dropped (s). */
export const LIVE_MAX_AGE_SEC = 180;
const TICK_MS = 1000;
const HISTORY_EVERY_SEC = 30;
const WEATHER_REFRESH_MS = 10 * 60 * 1000;
/** The server refits every ~10 min; check for a new model this often. */
const MODEL_REFRESH_MS = 3 * 60 * 1000;
const REPORTS_KEY = "truetransit.reports.v1";

export class LiveController {
  private readonly eta = new EtaEngine();
  private readonly detector = new ExtendedStopDetector();
  private listeners = new Set<() => void>();
  private snapshot!: Snapshot;
  private started = false;
  private version = 0;

  private obs: VehicleObservation[] = [];
  private labels = new Map<string, string>();
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private pollInFlight: Promise<void> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private weatherTimer: ReturnType<typeof setInterval> | null = null;
  private weatherRequestInFlight = false;
  private modelTimer: ReturnType<typeof setInterval> | null = null;
  private nextHistoryAt = 0;
  private wake = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (this.feed.connection !== "live") void this.pollNow();
  };

  feed: FeedState = INITIAL_FEED_STATE;
  liveWeather: LiveWeather | null = null;
  googleTraffic: GoogleTraffic | null = null;
  model: ModelInfo = { bundle: getActiveModel(), status: null, fetchedAt: null, error: null };
  reports: RiderReport[] = [];
  readonly sessionId = `s${Date.now().toString(36)}`;
  history: HistoryPoint[] = [];
  predictionsByStop: CorrectedEta[][] = route.stops.map(() => []);

  /** `clock` returns the current epoch ms (injectable for tests). */
  constructor(private readonly clock: () => number = Date.now) {
    this.refresh();
  }

  // ------------------------------------------------------------------ lifecycle
  start() {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    this.loadReports();
    void this.pollNow();
    void this.fetchContext();
    void this.fetchModel();
    this.modelTimer = setInterval(() => void this.fetchModel(), MODEL_REFRESH_MS);
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    this.weatherTimer = setInterval(() => void this.refreshWeather(), WEATHER_REFRESH_MS);
    // Retry right away when the network or the tab comes back.
    window.addEventListener("online", this.wake);
    document.addEventListener("visibilitychange", this.wake);
  }

  stop() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.weatherTimer) clearInterval(this.weatherTimer);
    if (this.modelTimer) clearInterval(this.modelTimer);
    this.pollTimer = this.tickTimer = this.weatherTimer = this.modelTimer = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.wake);
      document.removeEventListener("visibilitychange", this.wake);
    }
    this.started = false;
  }

  private tick() {
    const now = this.nowSec();
    if (now >= this.nextHistoryAt || now < this.nextHistoryAt - HISTORY_EVERY_SEC) {
      this.nextHistoryAt = now + HISTORY_EVERY_SEC;
      this.recordHistory();
    }
    this.refresh();
  }

  // ------------------------------------------------------------------ vehicle feed
  /** Poll /api/vehicles now (joining a request in flight) and schedule the next poll. */
  pollNow(): Promise<void> {
    if (this.pollInFlight) return this.pollInFlight;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.pollInFlight = this.pollOnce().finally(() => {
      this.pollInFlight = null;
      if (this.started && this.feed.nextPollAt !== null) {
        this.pollTimer = setTimeout(() => void this.pollNow(), Math.max(0, this.feed.nextPollAt - this.clock()));
      }
    });
    return this.pollInFlight;
  }

  private async pollOnce() {
    let body: VehicleFeedBody;
    try {
      const res = await fetch("/api/vehicles", { cache: "no-store" });
      if (!res.ok) throw new Error(`Server answered HTTP ${res.status}`);
      body = (await res.json()) as VehicleFeedBody;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.ingest(null, { ok: false, error: `Can't reach the TrueTransit server (${why}).` });
      return;
    }
    this.ingest(body);
  }

  /**
   * Take one /api/vehicles answer (or a failed request, `body` null). Fresh fixes update
   * the buses; the connection state follows the reconnect policy in feed-state.ts.
   */
  ingest(body: VehicleFeedBody | null, failure?: PollOutcome) {
    const vehicles = (body?.vehicles ?? []) as TelemetryFix[];
    if (body?.configured && body.status === "live" && !body.stale) {
      this.eta.ingestTelemetry(vehicles);
      for (const v of vehicles) this.labels.set(v.vehicleId, `Bus ${v.callName}`);
    }
    const outcome = body ? classifyFeedBody(body, vehicles.length) : (failure ?? { ok: false, error: "No response" });
    this.feed = nextFeedState(this.feed, outcome, this.clock());
    this.refresh();
  }

  // ------------------------------------------------------------------ model
  /** Fetch the model the server has learned from recorded trips and start using it. */
  async fetchModel() {
    try {
      const res = await fetch("/api/eta-model", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { model: unknown; status: HistoryStatus };
      if (!setActiveModel(body.model)) throw new Error("model failed validation");
      this.model = { bundle: getActiveModel(), status: body.status, fetchedAt: this.clock(), error: null };
    } catch (e) {
      // Keep using whatever model we had (the published schedule at worst).
      this.model = { ...this.model, error: e instanceof Error ? e.message : String(e) };
    }
    this.refresh();
  }

  // ------------------------------------------------------------------ context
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
    await this.pollWeather();
    if (this.started) this.refresh();
  }

  private async fetchContext() {
    await this.pollWeather();
    try {
      const res = await fetch("/api/traffic");
      this.googleTraffic = (await res.json()) as GoogleTraffic;
    } catch (e) {
      this.googleTraffic = { available: false, configured: false, error: String(e) };
    }
    this.refresh();
  }

  /** Model inputs: Google traffic and Open-Meteo weather when available, typical values otherwise. */
  context(): ContextState {
    const clock = serviceClock(this.clock());
    const hour = clock.secondsOfDay / 3600;
    const weekend = clock.dayOfWeek === 0 || clock.dayOfWeek === 6;
    const google = this.googleTraffic?.available && this.googleTraffic.congestion ? this.googleTraffic.congestion : null;
    const congestion = Object.fromEntries(
      CORRIDORS.map(({ id }) => [id, google ? google[id] : simulatedCongestion(id, hour, weekend)]),
    ) as Record<Corridor, number>;
    const live = this.liveWeather?.available ? this.liveWeather : null;
    const estimated: DataSource = "simulated";
    return {
      traffic: { congestion, source: google ? "google-routes" : estimated, demoBoost: 0 },
      weather: live
        ? { precipitationMm: live.precipitationMm, temperatureC: live.temperatureC, condition: live.condition, source: "open-meteo", observedAt: live.observedAt }
        : { precipitationMm: 0, temperatureC: 16, condition: "Unavailable", source: estimated },
      event: { active: false, name: "", venue: "", source: estimated },
    };
  }

  // ------------------------------------------------------------------ predictions
  private nowSec(): number {
    return serviceClock(this.clock()).secondsOfDay;
  }

  private recompute() {
    const now = this.nowSec();
    const ctx = this.context();
    this.obs = this.eta.observations(now).filter((o) => o.freshnessSec <= LIVE_MAX_AGE_SEC);
    this.detector.update(this.obs, now);
    const day = serviceClock(this.clock()).dayOfWeek;
    const reports = this.reports.filter((r) => r.sessionId === this.sessionId);
    const opts = { ctx, reports, weekend: day === 0 || day === 6, fleet: this.obs };
    this.predictionsByStop = route.stops.map((stop) =>
      this.obs.map((o) => this.eta.predictFor(o, stop.index, now, opts)).sort((a, b) => a.etaSec - b.etaSec),
    );
  }

  private recordHistory() {
    const ctx = this.context();
    const all = this.predictionsByStop.flat();
    this.history.push({
      t: this.nowSec(),
      emmet: effectiveCongestion(ctx, "emmet"),
      massie: effectiveCongestion(ctx, "massie"),
      grounds: effectiveCongestion(ctx, "grounds"),
      meanFreshness: this.obs.length ? this.obs.reduce((a, o) => a + o.freshnessSec, 0) / this.obs.length : 0,
      highConfidencePct: all.length ? (all.filter((p) => p.confidence === "high").length / all.length) * 100 : 0,
    });
    if (this.history.length > 360) this.history.shift();
  }

  /** Bus positions for the map (called every animation frame). */
  renderPositions(): { id: string; lat: number; lon: number; heading: number; moving: boolean }[] {
    return this.obs.map((o) => ({ id: o.vehicleId, ...route.pointAt(o.s), moving: o.stationarySec === 0 }));
  }

  // ------------------------------------------------------------------ reports
  submitReport(input: { category: ReportCategory; stopIndex: number | null; vehicleId: string | null; description: string }) {
    const report = makeReport({ ...input, simT: this.nowSec(), sessionId: this.sessionId });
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

  // ------------------------------------------------------------------ store
  private refresh() {
    this.recompute();
    this.publish();
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = () => this.snapshot;

  private vehicleViews(): VehicleView[] {
    return this.obs.map((o) => {
      const p = route.pointAt(o.s);
      const parked = o.stationarySec > 0;
      return {
        id: o.vehicleId,
        label: this.labels.get(o.vehicleId) ?? o.vehicleId,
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

  private publish() {
    const clock = serviceClock(this.clock());
    this.version++;
    this.snapshot = {
      at: this.clock(),
      t: clock.secondsOfDay,
      dayOfWeek: clock.dayOfWeek,
      service: serviceStatus(GOLD_SCHEDULE, clock.dayOfWeek, clock.secondsOfDay, serviceDate(this.clock())),
      feed: this.feed,
      ctx: this.context(),
      liveWeather: this.liveWeather,
      googleTraffic: this.googleTraffic,
      vehicles: this.vehicleViews(),
      predictionsByStop: this.predictionsByStop,
      activeStationary: this.detector.active(),
      extendedLog: [...this.detector.log],
      reports: this.reports,
      sessionId: this.sessionId,
      history: [...this.history],
      model: this.model,
      version: this.version,
    };
    this.listeners.forEach((l) => l());
  }
}
