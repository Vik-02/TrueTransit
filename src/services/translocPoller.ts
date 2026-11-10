/**
 * TransLoc vehicle telemetry poller (Issue #1).
 *
 * Polls a TransLoc OpenAPI 1.2-style `vehicles.json` endpoint every 5 s, parses
 * each vehicle's position, route and timestamp, and keeps the last good result so
 * callers always get something usable when the feed hiccups:
 *
 *   live         fresh data from the latest request
 *   cached       the latest request failed; serving the last good data (may be `stale`)
 *   unavailable  no request has succeeded yet
 *
 * Feed: by default it reads UVA's public live-map feed (DEFAULT_VEHICLES_URL), so the
 * app shows real Gold Line buses with no setup. Env vars (see `.env.example`) can point
 * it at another feed or set TRANSLOC_VEHICLES_URL=off to use only the simulation.
 */

export const DEFAULT_POLL_INTERVAL_MS = 5000;
export const DEFAULT_TIMEOUT_MS = 4000;
export const DEFAULT_MAX_STALE_MS = 30000;
export const DEFAULT_MAX_BACKOFF_MS = 60000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** One vehicle position report, normalised from the TransLoc payload. */
export interface TelemetryFix {
  vehicleId: string;
  /** Bus number shown to riders (TransLoc `call_name`). */
  callName: string;
  routeId: string | null;
  lat: number;
  lon: number;
  headingDeg: number | null;
  speedMps: number | null;
  /** When the vehicle reported this position (epoch ms). */
  timestamp: number;
}

export type FeedStatus = "live" | "cached" | "unavailable";

export interface TelemetrySnapshot {
  status: FeedStatus;
  vehicles: TelemetryFix[];
  /** When the served vehicle data was fetched (epoch ms), null if never. */
  fetchedAt: number | null;
  /** Cached data older than `maxStaleMs`. */
  stale: boolean;
  /** Why the latest request failed, null if it succeeded. */
  error: string | null;
}

export class TranslocParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranslocParseError";
  }
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const id = (x: unknown): string | null => (typeof x === "string" && x !== "" ? x : typeof x === "number" ? String(x) : null);

function parseVehicle(raw: unknown): TelemetryFix | null {
  if (!isObject(raw)) return null;
  const vehicleId = id(raw.vehicle_id);
  const loc = isObject(raw.location) ? raw.location : null;
  const lat = num(loc?.lat);
  const lon = num(loc?.lng);
  const timestamp = typeof raw.last_updated_on === "string" ? Date.parse(raw.last_updated_on) : NaN;
  if (vehicleId === null || lat === null || lon === null || !Number.isFinite(timestamp)) return null;
  const speedKmh = num(raw.speed);
  return {
    vehicleId,
    callName: id(raw.call_name) ?? vehicleId,
    routeId: id(raw.route_id),
    lat,
    lon,
    headingDeg: num(raw.heading),
    speedMps: speedKmh === null ? null : speedKmh / 3.6,
    timestamp,
  };
}

/**
 * Parse a TransLoc `vehicles.json` body. `data` is keyed by agency ID, each holding
 * a vehicle array. Malformed vehicles are skipped; a body without `data` throws.
 */
export function parseTranslocVehicles(body: unknown, opts: { routeIds?: string[] } = {}): TelemetryFix[] {
  if (!isObject(body) || !isObject(body.data)) {
    const reason = isObject(body) && typeof body.error === "string" ? `: ${body.error}` : "";
    throw new TranslocParseError(`TransLoc response has no data block${reason}`);
  }
  const groups = Array.isArray(body.data) ? [body.data] : Object.values(body.data);
  const fixes: TelemetryFix[] = [];
  for (const group of groups) {
    if (!Array.isArray(group)) continue;
    for (const raw of group) {
      const fix = parseVehicle(raw);
      if (fix) fixes.push(fix);
    }
  }
  const routes = opts.routeIds;
  return routes?.length ? fixes.filter((f) => f.routeId !== null && routes.includes(f.routeId)) : fixes;
}

const MPH_TO_MPS = 0.44704;

/** "/Date(1793886146000-0700)/" -> 1793886146000 (the number is already UTC epoch ms). */
function parseMsDate(x: unknown): number {
  const m = typeof x === "string" ? /\/Date\((-?\d+)(?:[+-]\d{4})?\)\//.exec(x) : null;
  return m ? Number(m[1]) : NaN;
}

/**
 * Parse RideSystems `GetMapVehiclePoints` output: the feed behind UVA's public live map
 * (uva.transloc.com). It is undocumented and unofficial: no published API or terms for
 * third-party use, so it may change without notice. Route IDs match UVA's GTFS route
 * IDs without the "TL-" prefix (Gold Line = 67). GroundSpeed is taken to be mph.
 * Buses flagged IsOnRoute=false (e.g. deadheading) are dropped.
 *
 * Report time: `TimeStamp` is unreliable. On 2026-11-05 it was correct overnight but
 * read 7 h in the future that morning. `Seconds` (age of the report) stayed consistent,
 * so when `now` is given the report time is `now - Seconds`; `TimeStamp` is the fallback.
 */
export function parseRideSystemsVehicles(body: unknown, opts: { routeIds?: string[]; now?: number } = {}): TelemetryFix[] {
  if (!Array.isArray(body)) throw new TranslocParseError("RideSystems response is not a vehicle list");
  const fixes: TelemetryFix[] = [];
  for (const raw of body) {
    if (!isObject(raw) || raw.IsOnRoute === false) continue;
    const vehicleId = id(raw.VehicleID);
    const lat = num(raw.Latitude);
    const lon = num(raw.Longitude);
    const ageSec = num(raw.Seconds);
    const timestamp =
      opts.now !== undefined && ageSec !== null && ageSec >= 0 ? opts.now - ageSec * 1000 : parseMsDate(raw.TimeStamp);
    if (vehicleId === null || lat === null || lon === null || !Number.isFinite(timestamp)) continue;
    const mph = num(raw.GroundSpeed);
    fixes.push({
      vehicleId,
      callName: id(raw.Name) ?? vehicleId,
      routeId: id(raw.RouteID),
      lat,
      lon,
      headingDeg: num(raw.Heading),
      speedMps: mph === null ? null : mph * MPH_TO_MPS,
      timestamp,
    });
  }
  const routes = opts.routeIds;
  return routes?.length ? fixes.filter((f) => f.routeId !== null && routes.includes(f.routeId)) : fixes;
}

/** Parse either supported format: a RideSystems vehicle array or a TransLoc OpenAPI 1.2 body. */
export function parseVehicles(body: unknown, opts: { routeIds?: string[]; now?: number } = {}): TelemetryFix[] {
  return Array.isArray(body) ? parseRideSystemsVehicles(body, opts) : parseTranslocVehicles(body, opts);
}

export interface TranslocPollerOptions {
  url: string;
  fetchImpl?: FetchLike;
  intervalMs?: number;
  timeoutMs?: number;
  maxStaleMs?: number;
  maxBackoffMs?: number;
  routeIds?: string[];
  headers?: Record<string, string>;
  /** Clock (epoch ms); injectable for tests. */
  now?: () => number;
  onUpdate?: (snapshot: TelemetrySnapshot) => void;
}

export class TranslocPoller {
  readonly url: string;
  readonly intervalMs: number;
  readonly timeoutMs: number;
  readonly maxStaleMs: number;
  readonly maxBackoffMs: number;
  readonly routeIds?: string[];
  readonly headers: Record<string, string>;

  consecutiveFailures = 0;
  /** Delay before the next scheduled poll (0 until the first poll completes). */
  nextDelayMs = 0;

  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly onUpdate?: (s: TelemetrySnapshot) => void;
  private lastGood: { vehicles: TelemetryFix[]; fetchedAt: number } | null = null;
  private snapshot: TelemetrySnapshot = { status: "unavailable", vehicles: [], fetchedAt: null, stale: false, error: null };
  private lastAttemptAt: number | null = null;
  private inFlight: Promise<TelemetrySnapshot> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;

  constructor(opts: TranslocPollerOptions) {
    this.url = opts.url;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.intervalMs = opts.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxStaleMs = opts.maxStaleMs ?? DEFAULT_MAX_STALE_MS;
    this.maxBackoffMs = opts.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.routeIds = opts.routeIds;
    this.headers = opts.headers ?? {};
    this.now = opts.now ?? Date.now;
    this.onUpdate = opts.onUpdate;
  }

  get isRunning() {
    return this.running;
  }

  getSnapshot(): TelemetrySnapshot {
    return this.snapshot;
  }

  /** Begin polling: one request now, then every `intervalMs` (longer after failures). */
  start() {
    if (this.running) return;
    this.running = true;
    void this.tick();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Request fresh data, unless a request is already in flight (joins it) or the last
   * one was under `intervalMs` ago (returns the current snapshot without a request).
   */
  pollOnce(): Promise<TelemetrySnapshot> {
    if (this.inFlight) return this.inFlight;
    if (this.lastAttemptAt !== null && this.now() - this.lastAttemptAt < this.intervalMs) {
      return Promise.resolve(this.snapshot);
    }
    return this.request();
  }

  private async tick() {
    if (!this.running) return;
    await (this.inFlight ?? this.request());
    if (!this.running) return;
    this.nextDelayMs =
      this.consecutiveFailures === 0
        ? this.intervalMs
        : Math.min(this.maxBackoffMs, this.intervalMs * 2 ** this.consecutiveFailures);
    this.timer = setTimeout(() => void this.tick(), this.nextDelayMs);
  }

  private request(): Promise<TelemetrySnapshot> {
    this.lastAttemptAt = this.now();
    this.inFlight = this.fetchVehicles()
      .then(
        (vehicles) => {
          this.consecutiveFailures = 0;
          this.lastGood = { vehicles, fetchedAt: this.now() };
          return { status: "live", vehicles, fetchedAt: this.lastGood.fetchedAt, stale: false, error: null } as TelemetrySnapshot;
        },
        (err: unknown) => {
          this.consecutiveFailures++;
          const error = err instanceof Error ? err.message : String(err);
          if (!this.lastGood) return { status: "unavailable", vehicles: [], fetchedAt: null, stale: false, error } as TelemetrySnapshot;
          const { vehicles, fetchedAt } = this.lastGood;
          return { status: "cached", vehicles, fetchedAt, stale: this.now() - fetchedAt > this.maxStaleMs, error } as TelemetrySnapshot;
        },
      )
      .then((snap) => {
        this.snapshot = snap;
        this.inFlight = null;
        this.onUpdate?.(snap);
        return snap;
      });
    return this.inFlight;
  }

  private async fetchVehicles(): Promise<TelemetryFix[]> {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    try {
      const res = await this.fetchImpl(this.url, {
        headers: { Accept: "application/json", ...this.headers },
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`TransLoc HTTP ${res.status}`);
      return parseVehicles(await res.json(), { routeIds: this.routeIds, now: this.now() });
    } catch (e) {
      if (timedOut) throw new Error(`TransLoc request timed out after ${this.timeoutMs} ms`);
      throw e;
    } finally {
      clearTimeout(timeout);
    }
  }
}

/**
 * UVA's public live-map feed (RideSystems GetMapVehiclePoints), used when no feed is
 * configured so a fresh clone shows real buses with no setup. The apiKey is the one the
 * public map page itself ships to every browser, not a private credential. Unofficial and
 * undocumented: it may change or stop working, in which case the app falls back to its
 * simulation.
 */
export const DEFAULT_VEHICLES_URL =
  "https://uva.transloc.com/Services/JSONPRelay.svc/GetMapVehiclePoints?apiKey=8882812681&isPublicMap=true";
/** Gold Line in the RideSystems feed (matches GTFS route TL-67). */
export const DEFAULT_ROUTE_IDS = ["67"];

/** Values of TRANSLOC_VEHICLES_URL that turn the live feed off and force the simulation. */
const DISABLED_VALUES = new Set(["off", "false", "0", "none", "simulated"]);

/**
 * Build a poller from environment variables, or null when the live feed is turned off.
 *   TRANSLOC_VEHICLES_URL    feed URL; unset or empty uses DEFAULT_VEHICLES_URL,
 *                            "off" disables the feed (simulated shuttles only)
 *   TRANSLOC_ROUTE_IDS       comma-separated route IDs to keep; defaults to the Gold
 *                            Line when using the default feed
 *   TRANSLOC_API_KEY         optional key, sent in TRANSLOC_API_KEY_HEADER (default X-Api-Key)
 */
export function createTranslocPollerFromEnv(
  env: Record<string, string | undefined>,
  extra: Partial<TranslocPollerOptions> = {},
): TranslocPoller | null {
  const configured = env.TRANSLOC_VEHICLES_URL?.trim();
  if (configured && DISABLED_VALUES.has(configured.toLowerCase())) return null;
  const url = configured || DEFAULT_VEHICLES_URL;
  let routeIds = env.TRANSLOC_ROUTE_IDS?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!routeIds?.length && !configured) routeIds = DEFAULT_ROUTE_IDS;
  const key = env.TRANSLOC_API_KEY?.trim();
  const headers = key ? { [env.TRANSLOC_API_KEY_HEADER?.trim() || "X-Api-Key"]: key } : {};
  return new TranslocPoller({ url, routeIds: routeIds?.length ? routeIds : undefined, headers, ...extra });
}
