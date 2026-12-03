/**
 * Server-side data for the multi-line view (every line except the Gold Line's full
 * TrueTransit experience):
 *
 *  - Catalog: the UTS routes UVA's public TransLoc map shows right now (refreshed every
 *    10 min, falling back to the bundled snapshot), plus the bundled CAT lines.
 *  - UTS live: bus positions from the public RideSystems vehicle feed (all routes, one
 *    request per 5 s per server). Arrival times are TrueTransit's own (src/ai/network/):
 *    history tables built from recorded trips plus a neural network correction, computed
 *    from those GPS positions. TransLoc's arrival estimates are not used.
 *  - CAT: scheduled departures from CAT's static GTFS. CAT has no public live feed we use.
 *
 * TRANSLOC_VEHICLES_URL=off turns off every live TransLoc request here too.
 */
import utsSnapshot from "@/data/lines-uts.json";
import catLines from "@/data/lines-cat.json";
import catScheduleJson from "@/data/cat-schedule.json";
import {
  GOLD_LINE_ID,
  UTS_ROUTES_URL,
  charlottesvilleMidnight,
  charlottesvilleNow,
  lineSummary,
  nextDepartures,
  tripsInWindow,
  utsLinesFromRideSystems,
  utsVehiclesUrl,
  type CatSchedule,
  type LineCatalog,
  type TransitLine,
} from "@/lib/lines";
import { TranslocPoller, type FetchLike, type TelemetryFix } from "./translocPoller";
import type { Run } from "@/lib/network";
import type { LinePrediction, NetworkModelStatus } from "@/server/network/service";

const CAT_WINDOW_MS = 150 * 60_000;

export interface NetworkVehicle extends LineVehicle {
  lineId: string;
}

export interface NetworkStatus {
  fetchedAt: number;
  uts: {
    status: "live" | "stale" | "unavailable" | "disabled";
    error: string | null;
    vehicles: NetworkVehicle[];
    runs: Run[];
  };
  /** UTS runs (TrueTransit ETAs) and CAT runs (timetable). */
  runs: Run[];
  /** The all-lines ETA model behind the UTS runs. */
  model: EtaModelSummary | null;
}

/** What the UI says about the model behind UTS ETAs. */
export interface EtaModelSummary {
  method: "neural" | "history";
  /** For one line's status: what that line's ETAs use right now. */
  lineMethod?: "neural" | "history";
  note: string;
  trainSamples: number;
  stopEvents: number;
  linesWithHistory: number;
  neuralMaeMin: number | null;
  historyMaeMin: number | null;
}

export type Predictor = (line: TransitLine, fixes: TelemetryFix[], nowMs: number) => LinePrediction[];

const summarize = (s: NetworkModelStatus): EtaModelSummary => ({
  method: s.use,
  note: s.metrics.note,
  trainSamples: s.metrics.trainSamples + s.metrics.valSamples,
  stopEvents: s.stopEvents,
  linesWithHistory: s.metrics.linesWithHistory,
  neuralMaeMin: s.metrics.neuralMaeMin,
  historyMaeMin: s.metrics.historyMaeMin,
});

const catSchedule = catScheduleJson as unknown as CatSchedule;
const CAT_LINES = catLines.lines as TransitLine[];
const UTS_SNAPSHOT = utsSnapshot.lines as TransitLine[];

const DISABLED_VALUES = new Set(["off", "false", "0", "none", "simulated"]);
export function liveDisabled(env: Record<string, string | undefined>): boolean {
  const v = env.TRANSLOC_VEHICLES_URL?.trim().toLowerCase();
  return !!v && DISABLED_VALUES.has(v);
}

const CATALOG_TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 5000;

async function getJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  const res = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!res.ok) throw new Error(`TransLoc HTTP ${res.status}`);
  return res.json();
}

// ---------------------------------------------------------------------------------------
// Catalog

export interface LineFeedsOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
  now?: () => number;
  /** TrueTransit ETAs for a line's buses; defaults to the server's all-lines model. */
  predictor?: Predictor;
  /** Model status for the UI; defaults to the server's all-lines model. */
  modelStatus?: () => NetworkModelStatus | null;
}

export class LineFeeds {
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private catalog: { value: LineCatalog; at: number } | null = null;
  private catalogInFlight: Promise<LineCatalog> | null = null;
  private vehiclePoller: TranslocPoller | null = null;
  private readonly ownPoller: boolean;
  private readonly predictor: Predictor | undefined;
  private readonly modelStatus: (() => NetworkModelStatus | null) | undefined;

  constructor(opts: LineFeedsOptions = {}) {
    this.env = opts.env ?? process.env;
    this.ownPoller = !!opts.fetchImpl;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = opts.now ?? Date.now;
    this.predictor = opts.predictor;
    this.modelStatus = opts.modelStatus;
  }

  /** All-routes vehicle poller: shared with the background model service unless a fetch was injected. */
  private async poller(): Promise<TranslocPoller> {
    if (this.vehiclePoller) return this.vehiclePoller;
    if (this.ownPoller) return (this.vehiclePoller = new TranslocPoller({ url: utsVehiclesUrl(), fetchImpl: this.fetchImpl, now: this.now }));
    const { getNetworkEtaService } = await import("@/server/network/service");
    return (this.vehiclePoller = getNetworkEtaService().getPoller());
  }

  private async predict(line: TransitLine, fixes: TelemetryFix[], nowMs: number): Promise<LinePrediction[]> {
    if (this.predictor) return this.predictor(line, fixes, nowMs);
    const { getNetworkEtaService } = await import("@/server/network/service");
    return getNetworkEtaService().predict(line, fixes, nowMs);
  }

  private async model(): Promise<EtaModelSummary | null> {
    if (this.modelStatus) {
      const s = this.modelStatus();
      return s ? summarize(s) : null;
    }
    if (this.predictor) return null;
    const { getNetworkEtaService } = await import("@/server/network/service");
    return summarize(getNetworkEtaService().status());
  }

  get live() {
    return !liveDisabled(this.env);
  }

  /** All lines: current TransLoc UTS routes (or the snapshot) + CAT lines relevant to UVA. */
  async getCatalog(): Promise<LineCatalog> {
    if (this.catalog && this.now() - this.catalog.at < CATALOG_TTL_MS) return this.catalog.value;
    if (this.catalogInFlight) return this.catalogInFlight;
    this.catalogInFlight = this.loadCatalog().finally(() => (this.catalogInFlight = null));
    return this.catalogInFlight;
  }

  private async loadCatalog(): Promise<LineCatalog> {
    let uts = UTS_SNAPSHOT;
    let utsSource: LineCatalog["utsSource"] = "snapshot";
    let utsRetrievedAt: string | null = utsSnapshot.retrievedAt;
    if (this.live) {
      try {
        const fresh = utsLinesFromRideSystems(await getJson(this.fetchImpl, UTS_ROUTES_URL));
        // The Gold Line must always exist; an empty or Gold-less answer is treated as a failure.
        if (fresh.some((l) => l.id === GOLD_LINE_ID)) {
          uts = fresh;
          utsSource = "transloc-live";
          utsRetrievedAt = new Date(this.now()).toISOString();
        }
      } catch {
        // keep the snapshot
      }
    }
    if (!uts.some((l) => l.id === GOLD_LINE_ID)) uts = UTS_SNAPSHOT;
    const value: LineCatalog = { lines: [...uts, ...CAT_LINES], utsSource, utsRetrievedAt, catRetrievedAt: catLines.retrievedAt };
    // Cache failures for a shorter time so the live list comes back soon.
    this.catalog = { value, at: utsSource === "snapshot" && this.live ? this.now() - CATALOG_TTL_MS + 60_000 : this.now() };
    return value;
  }

  async getLine(id: string): Promise<TransitLine | null> {
    const cat = await this.getCatalog();
    return cat.lines.find((l) => l.id === id) ?? null;
  }

  // -------------------------------------------------------------------------------------
  // Live status per line

  async getStatus(line: TransitLine): Promise<LineStatus> {
    if (line.agency === "cat") return catStatus(line, this.now());
    if (!this.live) {
      return { kind: "live", lineId: line.id, status: "disabled", vehicles: [], arrivals: {}, fetchedAt: null, error: null, model: null };
    }
    const snap = await (await this.poller()).pollOnce();
    const vehicles = snap.vehicles.filter((v) => v.routeId === line.sourceRouteId);
    const now = this.now();
    const byStop: Record<string, Arrival[]> = {};
    let lineMethod: "neural" | "history" | undefined;
    if (snap.status !== "unavailable") {
      for (const p of await this.predict(line, vehicles, now)) {
        lineMethod = p.method;
        (byStop[p.stopId] ??= []).push({ at: p.at, vehicleId: p.vehicleId, source: "truetransit" });
      }
      for (const list of Object.values(byStop)) list.sort((x, y) => x.at - y.at);
    }
    return {
      kind: "live",
      lineId: line.id,
      status: snap.status === "unavailable" ? "unavailable" : snap.stale ? "stale" : "live",
      vehicles: vehicles.map(({ vehicleId, callName, lat, lon, headingDeg, speedMps, timestamp }) => ({
        vehicleId,
        callName,
        lat,
        lon,
        headingDeg,
        speedMps,
        timestamp,
      })),
      arrivals: byStop,
      fetchedAt: snap.fetchedAt,
      error: snap.error,
      model: await this.model().then((m) => (m ? { ...m, lineMethod } : m)),
    };
  }

  // -------------------------------------------------------------------------------------
  // Whole network (the "All lines" view and the trip planner)

  /**
   * Every UTS bus with TrueTransit's ETAs grouped into runs (one per bus), plus scheduled
   * CAT trips in the next 2.5 hours. The browser swaps in its own Gold Line runs (the
   * full Gold Line model runs there).
   */
  async getNetworkStatus(): Promise<NetworkStatus> {
    const catalog = await this.getCatalog();
    const now = this.now();
    const catRuns: Run[] = catalog.lines
      .filter((l) => l.agency === "cat")
      .flatMap((l) =>
        tripsInWindow(catSchedule, l.sourceRouteId, now, CAT_WINDOW_MS, charlottesvilleMidnight).map((t) => ({
          lineId: l.id,
          key: `${l.id}:${t.key}`,
          headsign: t.headsign,
          source: "schedule" as const,
          calls: t.calls,
          loop: false,
        })),
      );
    if (!this.live) {
      return { fetchedAt: now, uts: { status: "disabled", error: null, vehicles: [], runs: [] }, runs: catRuns, model: null };
    }
    const uts = catalog.lines.filter((l) => l.agency === "uts");
    const lineByRoute = new Map(uts.map((l) => [l.sourceRouteId, l]));
    const snap = await (await this.poller()).pollOnce();
    const names = new Map(snap.vehicles.map((v) => [v.vehicleId, v.callName]));
    const runs: Run[] = [];
    if (snap.status !== "unavailable") {
      for (const line of uts) {
        const fixes = snap.vehicles.filter((v) => v.routeId === line.sourceRouteId);
        if (!fixes.length) continue;
        const byRun = new Map<string, Run>();
        for (const p of await this.predict(line, fixes, now)) {
          const key = `${line.id}:${p.vehicleId}`;
          let run = byRun.get(key);
          if (!run) {
            const name = names.get(p.vehicleId);
            byRun.set(key, (run = { lineId: line.id, key, label: name ? `Bus ${name}` : undefined, source: "truetransit", calls: [], loop: true }));
          }
          run.calls.push({ stopId: p.stopId, at: p.at });
        }
        for (const run of byRun.values()) {
          run.calls.sort((x, y) => x.at - y.at);
          runs.push(run);
        }
      }
    }
    const vehicles = snap.vehicles.flatMap((v) => {
      const line = v.routeId ? lineByRoute.get(v.routeId) : undefined;
      if (!line) return [];
      const { vehicleId, callName, lat, lon, headingDeg, speedMps, timestamp } = v;
      return [{ lineId: line.id, vehicleId, callName, lat, lon, headingDeg, speedMps, timestamp }];
    });
    return {
      fetchedAt: now,
      uts: {
        status: snap.status === "unavailable" ? "unavailable" : snap.stale ? "stale" : "live",
        error: snap.error,
        vehicles,
        runs,
      },
      runs: [...runs, ...catRuns],
      model: await this.model(),
    };
  }
}

// ---------------------------------------------------------------------------------------
// Shapes shared with the client

export interface Arrival {
  /** Epoch ms. */
  at: number;
  vehicleId?: string;
  /** Trip description for scheduled departures. */
  headsign?: string;
  /** "truetransit": TrueTransit's ETA from live GPS + recorded trips; "schedule": CAT timetable. */
  source: "truetransit" | "schedule";
}

export type LineVehicle = Pick<TelemetryFix, "vehicleId" | "callName" | "lat" | "lon" | "headingDeg" | "speedMps" | "timestamp">;

export interface LineStatus {
  /** "live" = UTS (live GPS + TrueTransit ETAs); "schedule" = CAT timetable. */
  kind: "live" | "schedule";
  lineId: string;
  status: "live" | "stale" | "unavailable" | "disabled" | "scheduled";
  vehicles: LineVehicle[];
  /** Upcoming arrivals by stop id, soonest first. */
  arrivals: Record<string, Arrival[]>;
  fetchedAt: number | null;
  error: string | null;
  /** The ETA model behind UTS arrivals (null for CAT or when unknown). */
  model?: EtaModelSummary | null;
}

export interface UtsArrival {
  /** RideSystems RouteID. */
  routeId: string;
  stopId: string;
  at: number;
  vehicleId?: string;
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;

/**
 * RideSystems `GetStopArrivalTimes` (version 2). Kept for reference and tests only:
 * TrueTransit no longer shows TransLoc's arrival estimates. One entry per route stop with `Times`,
 * each carrying `Seconds` until arrival. Times are anchored to `fetchedAt` (the feed's own
 * timestamps can be skewed, as with the vehicle feed).
 */
export function parseRideSystemsArrivals(body: unknown, fetchedAt: number): UtsArrival[] {
  if (!Array.isArray(body)) throw new Error("RideSystems arrivals response is not a list");
  const out: UtsArrival[] = [];
  for (const stop of body) {
    if (!isObject(stop) || !Array.isArray(stop.Times)) continue;
    const stopId = stop.RouteStopId ?? stop.RouteStopID;
    if (stopId === undefined || stopId === null) continue;
    for (const t of stop.Times) {
      if (!isObject(t) || typeof t.Seconds !== "number" || !Number.isFinite(t.Seconds) || t.Seconds < 0) continue;
      if (t.IsDeparted === true) continue;
      out.push({
        routeId: String(stop.RouteId ?? stop.RouteID ?? ""),
        stopId: String(stopId),
        at: fetchedAt + t.Seconds * 1000,
        ...(t.VehicleId !== undefined && t.VehicleId !== null ? { vehicleId: String(t.VehicleId) } : {}),
      });
    }
  }
  return out;
}

/** Next scheduled departures at every stop of a CAT line. */
export function catStatus(line: TransitLine, nowMs: number, schedule: CatSchedule = catSchedule, perStop = 3): LineStatus {
  const now = charlottesvilleNow(nowMs);
  const arrivals: Record<string, Arrival[]> = {};
  for (const stop of line.stops) {
    const deps = nextDepartures(schedule, line.sourceRouteId, stop.id, now, perStop);
    if (deps.length) {
      arrivals[stop.id] = deps.map((d) => ({ at: nowMs + (d.sec - now.sec) * 1000, headsign: d.headsign, source: "schedule" }));
    }
  }
  return { kind: "schedule", lineId: line.id, status: "scheduled", vehicles: [], arrivals, fetchedAt: nowMs, error: null };
}

/** Catalog without geometry, for the line picker. */
export const catalogIndex = (c: LineCatalog) => ({
  lines: c.lines.map(lineSummary),
  utsSource: c.utsSource,
  utsRetrievedAt: c.utsRetrievedAt,
  catRetrievedAt: c.catRetrievedAt,
});

let shared: LineFeeds | null = null;
/** One instance per server process (rate limits and caches are per instance). */
export function lineFeeds(): LineFeeds {
  shared ??= new LineFeeds();
  return shared;
}
