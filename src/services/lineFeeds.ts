/**
 * Server-side data for the multi-line view (every line except the Gold Line's full
 * TrueTransit experience):
 *
 *  - Catalog: the UTS routes UVA's public TransLoc map shows right now (refreshed every
 *    10 min, falling back to the bundled snapshot), plus the bundled CAT lines.
 *  - UTS live: bus positions from the public RideSystems vehicle feed (all routes, one
 *    request per 5 s per server) and TransLoc's own stop arrival estimates (per route,
 *    cached 15 s). Unofficial and undocumented feeds; labelled as TransLoc data in the UI.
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
  utsArrivalsUrl,
  utsLinesFromRideSystems,
  utsVehiclesUrl,
  type CatSchedule,
  type LineCatalog,
  type TransitLine,
} from "@/lib/lines";
import { TranslocPoller, type FetchLike, type TelemetryFix } from "./translocPoller";
import type { Run } from "@/lib/network";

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
  /** UTS runs (TransLoc estimates) and CAT runs (timetable). */
  runs: Run[];
}

const catSchedule = catScheduleJson as unknown as CatSchedule;
const CAT_LINES = catLines.lines as TransitLine[];
const UTS_SNAPSHOT = utsSnapshot.lines as TransitLine[];

const DISABLED_VALUES = new Set(["off", "false", "0", "none", "simulated"]);
export function liveDisabled(env: Record<string, string | undefined>): boolean {
  const v = env.TRANSLOC_VEHICLES_URL?.trim().toLowerCase();
  return !!v && DISABLED_VALUES.has(v);
}

const CATALOG_TTL_MS = 10 * 60_000;
const ARRIVALS_TTL_MS = 15_000;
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
}

export class LineFeeds {
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private catalog: { value: LineCatalog; at: number } | null = null;
  private catalogInFlight: Promise<LineCatalog> | null = null;
  private vehiclePoller: TranslocPoller | null = null;
  private arrivals = new Map<string, { at: number; value: Promise<UtsArrival[]> }>();

  constructor(opts: LineFeedsOptions = {}) {
    this.env = opts.env ?? process.env;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = opts.now ?? Date.now;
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
      return { kind: "live", lineId: line.id, status: "disabled", vehicles: [], arrivals: {}, fetchedAt: null, error: null };
    }
    this.vehiclePoller ??= new TranslocPoller({ url: utsVehiclesUrl(), fetchImpl: this.fetchImpl, now: this.now });
    const [snap, arrivals] = await Promise.all([
      this.vehiclePoller.pollOnce(),
      this.getArrivals(line.sourceRouteId).then(
        (a) => ({ ok: true as const, a }),
        (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }),
      ),
    ]);
    const vehicles = snap.vehicles.filter((v) => v.routeId === line.sourceRouteId);
    const byStop: Record<string, Arrival[]> = {};
    if (arrivals.ok) {
      for (const a of arrivals.a) {
        (byStop[a.stopId] ??= []).push({ at: a.at, vehicleId: a.vehicleId, source: "transloc" });
      }
      for (const list of Object.values(byStop)) list.sort((x, y) => x.at - y.at);
    }
    return {
      kind: "live",
      lineId: line.id,
      status: snap.status === "unavailable" && !arrivals.ok ? "unavailable" : snap.stale ? "stale" : "live",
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
      error: snap.error ?? (arrivals.ok ? null : arrivals.error),
    };
  }

  // -------------------------------------------------------------------------------------
  // Whole network (the "All lines" view and the trip planner)

  /**
   * Every UTS bus with TransLoc's arrival estimates grouped into runs (one per bus), plus
   * scheduled CAT trips in the next 2.5 hours. The Gold Line's TrueTransit ETAs are added
   * in the browser, where the model runs.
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
      return { fetchedAt: now, uts: { status: "disabled", error: null, vehicles: [], runs: [] }, runs: catRuns };
    }
    const uts = catalog.lines.filter((l) => l.agency === "uts");
    const lineByRoute = new Map(uts.map((l) => [l.sourceRouteId, l]));
    this.vehiclePoller ??= new TranslocPoller({ url: utsVehiclesUrl(), fetchImpl: this.fetchImpl, now: this.now });
    const [snap, arrivals] = await Promise.all([
      this.vehiclePoller.pollOnce(),
      this.getArrivals(uts.map((l) => l.sourceRouteId).join(",")).then(
        (a) => ({ ok: true as const, a }),
        (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }),
      ),
    ]);
    const names = new Map(snap.vehicles.map((v) => [v.vehicleId, v.callName]));
    const byRun = new Map<string, Run>();
    if (arrivals.ok) {
      for (const a of arrivals.a) {
        const line = lineByRoute.get(a.routeId);
        if (!line || !a.vehicleId) continue;
        const key = `${line.id}:${a.vehicleId}`;
        let run = byRun.get(key);
        if (!run) {
          const name = names.get(a.vehicleId);
          byRun.set(key, (run = { lineId: line.id, key, label: name ? `Bus ${name}` : undefined, source: "transloc", calls: [], loop: true }));
        }
        run.calls.push({ stopId: a.stopId, at: a.at });
      }
      for (const run of byRun.values()) run.calls.sort((x, y) => x.at - y.at);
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
        status: snap.status === "unavailable" && !arrivals.ok ? "unavailable" : snap.stale ? "stale" : "live",
        error: snap.error ?? (arrivals.ok ? null : arrivals.error),
        vehicles,
        runs: [...byRun.values()],
      },
      runs: [...byRun.values(), ...catRuns],
    };
  }

  private getArrivals(routeId: string): Promise<UtsArrival[]> {
    const hit = this.arrivals.get(routeId);
    if (hit && this.now() - hit.at < ARRIVALS_TTL_MS) return hit.value;
    const at = this.now();
    const value = getJson(this.fetchImpl, utsArrivalsUrl(routeId)).then((body) => parseRideSystemsArrivals(body, at));
    this.arrivals.set(routeId, { at, value });
    value.catch(() => {
      if (this.arrivals.get(routeId)?.value === value) this.arrivals.delete(routeId);
    });
    return value;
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
  source: "transloc" | "schedule";
}

export type LineVehicle = Pick<TelemetryFix, "vehicleId" | "callName" | "lat" | "lon" | "headingDeg" | "speedMps" | "timestamp">;

export interface LineStatus {
  /** "live" = UTS (TransLoc data); "schedule" = CAT timetable. */
  kind: "live" | "schedule";
  lineId: string;
  status: "live" | "stale" | "unavailable" | "disabled" | "scheduled";
  vehicles: LineVehicle[];
  /** Upcoming arrivals by stop id, soonest first. */
  arrivals: Record<string, Arrival[]>;
  fetchedAt: number | null;
  error: string | null;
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
 * RideSystems `GetStopArrivalTimes` (version 2): one entry per route stop with `Times`,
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
