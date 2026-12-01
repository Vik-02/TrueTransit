/**
 * Multi-line catalog: every UTS route UVA's public TransLoc map currently shows, plus the
 * Charlottesville Area Transit (CAT) routes that serve Grounds or UVA Health.
 *
 * Pure functions over the two sources so they are easy to test:
 *  - UTS: RideSystems `GetRoutesForMapWithScheduleWithEncodedLine` (the route list behind
 *    uva.transloc.com). Unofficial and undocumented, like the vehicle feed.
 *  - CAT: the City of Charlottesville's static GTFS feed (schedule only; CAT has no public
 *    live vehicle feed we can read).
 *
 * The Gold Line (UTS route 67) keeps the full TrueTransit experience (live tracking +
 * history-based ETAs); every other line gets the generic line view.
 */
import { parseCsv, type GtfsFiles } from "./gtfs";

export type LatLon = [number, number];
export type Agency = "uts" | "cat";

/** The line that has TrueTransit's own simulation and ETA model. */
export const GOLD_LINE_ID = "uts-67";

/**
 * UVA's public TransLoc / RideSystems endpoints (the ones uva.transloc.com uses). The
 * apiKey is the one the public map page ships to every browser, not a private credential.
 */
export const RIDESYSTEMS_BASE = "https://uva.transloc.com/Services/JSONPRelay.svc";
export const RIDESYSTEMS_PUBLIC_KEY = "8882812681";
export const UTS_ROUTES_URL = `${RIDESYSTEMS_BASE}/GetRoutesForMapWithScheduleWithEncodedLine?apiKey=${RIDESYSTEMS_PUBLIC_KEY}&isDispatch=false`;
export const utsArrivalsUrl = (routeId: string) =>
  `${RIDESYSTEMS_BASE}/GetStopArrivalTimes?apiKey=${RIDESYSTEMS_PUBLIC_KEY}&routeIds=${encodeURIComponent(routeId)}&version=2`;
export const utsVehiclesUrl = () => `${RIDESYSTEMS_BASE}/GetMapVehiclePoints?apiKey=${RIDESYSTEMS_PUBLIC_KEY}&isPublicMap=true`;
/** The official public tracker page for a UTS route. */
export const utsTrackerUrl = (routeId: string) => `https://uva.transloc.com/routes/${encodeURIComponent(routeId)}/stops`;

export interface LineSummary {
  /** "uts-68", "cat-7", "cat-Trolley". */
  id: string;
  agency: Agency;
  /** Route ID in the source feed (RideSystems RouteID or CAT GTFS route_id). */
  sourceRouteId: string;
  name: string;
  /** Badge text, e.g. "7" or "T" for CAT routes. */
  shortName?: string;
  /** Service variant / description, e.g. "Post-6PM/Weekends". */
  variant?: string;
  /** "#rrggbb". */
  color: string;
}

export interface LineStop {
  /** RideSystems RouteStopID (UTS) or GTFS stop_id (CAT). */
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** UTS: RideSystems AddressID, shared by the same physical stop on every route. */
  addressId?: string;
  /** UTS: scheduled seconds from this stop to the next (dwell + running time). */
  secondsToNext?: number;
}

export interface TransitLine extends LineSummary {
  /** One or more polylines (CAT routes have a shape per direction / variant). */
  paths: LatLon[][];
  stops: LineStop[];
}

export interface LineCatalog {
  lines: TransitLine[];
  /** Where the UTS lines came from. */
  utsSource: "transloc-live" | "snapshot";
  utsRetrievedAt: string | null;
  catRetrievedAt: string | null;
}

export const lineSummary = ({ id, agency, sourceRouteId, name, shortName, variant, color }: LineSummary): LineSummary => ({
  id,
  agency,
  sourceRouteId,
  name,
  ...(shortName ? { shortName } : {}),
  ...(variant ? { variant } : {}),
  color,
});

/** Dark text on light line colours (Gold, yellow), white text otherwise. */
export function textOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? "#1f2937" : "#ffffff";
}

const normColor = (c: unknown, fallback = "#64748b") => {
  const s = typeof c === "string" ? c.trim().replace(/^#/, "") : "";
  return /^[0-9a-f]{6}$/i.test(s) ? `#${s.toLowerCase()}` : fallback;
};
const round5 = (x: number) => Math.round(x * 1e5) / 1e5;

/** Decode a Google encoded polyline (precision 5). */
export function decodePolyline(encoded: string): LatLon[] {
  const out: LatLon[] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = (): number | null => {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      if (i >= encoded.length) return null; // truncated input
      b = encoded.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < encoded.length) {
    const dLat = next();
    const dLon = next();
    if (dLat === null || dLon === null) break;
    lat += dLat;
    lon += dLon;
    out.push([lat / 1e5, lon / 1e5]);
  }
  return out;
}

/** Douglas-Peucker simplification in a local flat frame; tolerance in metres. */
export function simplifyPath(path: LatLon[], toleranceM = 4): LatLon[] {
  if (path.length <= 2) return path.map(([a, b]) => [round5(a), round5(b)]);
  const kx = 111_320 * Math.cos((path[0][0] * Math.PI) / 180);
  const ky = 111_320;
  const keep = new Uint8Array(path.length);
  keep[0] = keep[path.length - 1] = 1;
  const stack: [number, number][] = [[0, path.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const ax = path[s][1] * kx;
    const ay = path[s][0] * ky;
    const dx = path[e][1] * kx - ax;
    const dy = path[e][0] * ky - ay;
    const len2 = dx * dx + dy * dy;
    let best = -1;
    let bestD = toleranceM;
    for (let k = s + 1; k < e; k++) {
      const px = path[k][1] * kx - ax;
      const py = path[k][0] * ky - ay;
      const u = len2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
      const d = Math.hypot(px - u * dx, py - u * dy);
      if (d > bestD) {
        bestD = d;
        best = k;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([s, best], [best, e]);
    }
  }
  return path.filter((_, k) => keep[k]).map(([a, b]) => [round5(a), round5(b)]);
}

// ---------------------------------------------------------------------------------------
// UTS (RideSystems route list)

/** Route IDs that are internal (training / test / charter) and never shown to riders. */
const UTS_HIDDEN = /training|test route|please ignore|charter/i;

/**
 * Lines from RideSystems `GetRoutesForMapWithScheduleWithEncodedLine`: every route the
 * public map shows (IsVisibleOnMap), in the map's order, with its current stops and line.
 */
export function utsLinesFromRideSystems(body: unknown): TransitLine[] {
  if (!Array.isArray(body)) throw new Error("RideSystems route list is not an array");
  const lines: (TransitLine & { order: number })[] = [];
  for (const r of body as Record<string, unknown>[]) {
    if (!r || typeof r !== "object" || r.IsVisibleOnMap === false) continue;
    const routeId = typeof r.RouteID === "number" || typeof r.RouteID === "string" ? String(r.RouteID) : null;
    const name = typeof r.Description === "string" ? r.Description.trim() : "";
    if (!routeId || !name || UTS_HIDDEN.test(name)) continue;
    const rawStops = Array.isArray(r.Stops) ? (r.Stops as Record<string, unknown>[]) : [];
    const stops: LineStop[] = rawStops
      .filter((s) => typeof s.Latitude === "number" && typeof s.Longitude === "number")
      .sort((a, b) => Number(a.Order ?? 0) - Number(b.Order ?? 0))
      .map((s) => ({
        id: String(s.RouteStopID ?? s.AddressID),
        // TransLoc numbers duplicate stop names ("... Garage (4)"); riders don't need that.
        name: String(s.Name ?? s.Description ?? "Stop").trim().replace(/\s*\(\d+\)$/, ""),
        lat: round5(s.Latitude as number),
        lon: round5(s.Longitude as number),
        ...(s.AddressID !== undefined && s.AddressID !== null ? { addressId: String(s.AddressID) } : {}),
        ...(typeof s.SecondsToNextStop === "number"
          ? { secondsToNext: Math.max(0, Math.round(s.SecondsToNextStop + (typeof s.SecondsAtStop === "number" ? s.SecondsAtStop : 0))) }
          : {}),
      }));
    const decoded = typeof r.EncodedPolyline === "string" && r.EncodedPolyline ? decodePolyline(r.EncodedPolyline) : [];
    const path = decoded.length >= 2 ? decoded : stops.map((s) => [s.lat, s.lon] as LatLon);
    const variant = typeof r.InfoText === "string" ? r.InfoText.trim() : "";
    lines.push({
      id: `uts-${routeId}`,
      agency: "uts",
      sourceRouteId: routeId,
      name,
      ...(variant ? { variant } : {}),
      color: normColor(r.MapLineColor, "#232d4b"),
      paths: path.length >= 2 ? [simplifyPath(path)] : [],
      stops,
      order: Number(r.Order ?? 0),
    });
  }
  return lines.sort((a, b) => a.order - b.order).map(({ order: _o, ...l }) => (void _o, l));
}

// ---------------------------------------------------------------------------------------
// CAT (static GTFS)

const R_EARTH = 6371000;
function haversine(a: LatLon, b: LatLon): number {
  const r = (x: number) => (x * Math.PI) / 180;
  const dLat = r(b[0] - a[0]);
  const dLon = r(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

/** A CAT route counts as relevant to UVA if it has a stop this close to a UTS stop. */
export const CAT_RELEVANCE_RADIUS_M = 200;

const table = (files: GtfsFiles, name: string, required = true) => {
  const text = files[name];
  if (text === undefined) {
    if (required) throw new Error(`GTFS feed has no ${name}`);
    return [];
  }
  return parseCsv(text);
};

const toSec = (t: string) => {
  const [h, m, s] = t.split(":").map(Number);
  return h * 3600 + m * 60 + (s || 0);
};

/** "7A UVA Health/BRSC/Mall Dr" -> "UVA Health/BRSC/Mall Dr"; title-cases ALL-CAPS shapes. */
function shapeLabel(shapeId: string): string {
  const rest = shapeId.replace(/^\S+\s+/, "").trim() || shapeId;
  return rest === rest.toUpperCase() ? rest.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : rest;
}

export interface CatService {
  /** Weekdays served, 0 = Sunday. */
  days: number[];
  startDate: string;
  endDate: string;
  /** calendar_dates.txt exceptions. */
  added: string[];
  removed: string[];
}

/**
 * One scheduled trip: [service index, headsign index, pattern index, ...times], one time
 * (seconds after midnight of the service day, may exceed 86400) per stop of the pattern.
 */
export type CatTrip = number[];

export interface CatRouteSchedule {
  headsigns: string[];
  /** Stop sequences (GTFS stop_ids) shared by trips. */
  patterns: string[][];
  trips: CatTrip[];
}

export interface CatSchedule {
  serviceIds: string[];
  services: CatService[];
  routes: Record<string, CatRouteSchedule>;
  source?: string;
  retrievedAt?: string;
}

/**
 * CAT lines and schedules from the GTFS feed, keeping routes with a stop within
 * CAT_RELEVANCE_RADIUS_M of any of `uvaStops` (UTS stops), or the explicit `include` list.
 */
export function catFromGtfs(
  files: GtfsFiles,
  uvaStops: LatLon[],
  opts: { include?: string[]; radiusM?: number } = {},
): { lines: TransitLine[]; schedule: CatSchedule } {
  const radius = opts.radiusM ?? CAT_RELEVANCE_RADIUS_M;
  const routes = table(files, "routes.txt");
  const trips = table(files, "trips.txt");
  const stopById = new Map(table(files, "stops.txt").map((s) => [s.stop_id, s]));
  const tripById = new Map(trips.map((t) => [t.trip_id, t]));

  // stop_times grouped by trip, in sequence.
  const byTrip = new Map<string, Record<string, string>[]>();
  for (const st of table(files, "stop_times.txt")) {
    if (!tripById.has(st.trip_id)) continue;
    let list = byTrip.get(st.trip_id);
    if (!list) byTrip.set(st.trip_id, (list = []));
    list.push(st);
  }
  for (const list of byTrip.values()) list.sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));

  const pos = (id: string): LatLon | null => {
    const s = stopById.get(id);
    return s ? [Number(s.stop_lat), Number(s.stop_lon)] : null;
  };
  const nearUva = (p: LatLon) => uvaStops.some((u) => haversine(p, u) <= radius);

  const shapes = new Map<string, [number, number, number][]>();
  for (const p of table(files, "shapes.txt", false)) {
    let list = shapes.get(p.shape_id);
    if (!list) shapes.set(p.shape_id, (list = []));
    list.push([Number(p.shape_pt_lat), Number(p.shape_pt_lon), Number(p.shape_pt_sequence)]);
  }
  const shapePath = (id: string): LatLon[] =>
    [...(shapes.get(id) ?? [])].sort((a, b) => a[2] - b[2]).map(([a, b]) => [a, b]);

  // Services.
  const calendar = table(files, "calendar.txt", false);
  const dates = table(files, "calendar_dates.txt", false);
  const serviceIds = [...new Set([...calendar.map((c) => c.service_id), ...dates.map((d) => d.service_id)])].filter(Boolean);
  const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const services: CatService[] = serviceIds.map((sid) => {
    const c = calendar.find((x) => x.service_id === sid);
    return {
      days: c ? DAYS.map((d, i) => (c[d] === "1" ? i : -1)).filter((i) => i >= 0) : [],
      startDate: c?.start_date ?? "00000000",
      endDate: c?.end_date ?? "99999999",
      added: dates.filter((d) => d.service_id === sid && d.exception_type === "1").map((d) => d.date),
      removed: dates.filter((d) => d.service_id === sid && d.exception_type === "2").map((d) => d.date),
    };
  });
  const svcIndex = new Map(serviceIds.map((s, i) => [s, i]));

  const lines: TransitLine[] = [];
  const schedRoutes: Record<string, CatRouteSchedule> = {};
  const sorted = [...routes].sort((a, b) => Number(a.route_sort_order || 0) - Number(b.route_sort_order || 0));
  for (const r of sorted) {
    const rTrips = trips.filter((t) => t.route_id === r.route_id && byTrip.has(t.trip_id));
    if (!rTrips.length) continue;
    const servedIds = new Set(rTrips.flatMap((t) => byTrip.get(t.trip_id)!.map((st) => st.stop_id)));
    const relevant =
      opts.include?.includes(r.route_id) || [...servedIds].some((id) => (pos(id) ? nearUva(pos(id)!) : false));
    if (!relevant) continue;

    // Stop order: the most common stop pattern per direction, direction 0 first, then any
    // stops only served by variants.
    const order: string[] = [];
    const add = (id: string) => {
      if (!order.includes(id) && stopById.has(id)) order.push(id);
    };
    for (const dir of ["0", "1", ""]) {
      const counts = new Map<string, { n: number; ids: string[] }>();
      for (const t of rTrips.filter((t) => (t.direction_id ?? "") === dir)) {
        const ids = byTrip.get(t.trip_id)!.map((st) => st.stop_id);
        const key = ids.join(",");
        const c = counts.get(key);
        counts.set(key, { n: (c?.n ?? 0) + 1, ids });
      }
      const top = [...counts.values()].sort((a, b) => b.n - a.n)[0];
      top?.ids.forEach(add);
    }
    for (const t of rTrips) byTrip.get(t.trip_id)!.forEach((st) => add(st.stop_id));

    // Schedule: every trip with its time at each stop of its pattern.
    const headsigns: string[] = [];
    const hIndex = (h: string) => {
      let i = headsigns.indexOf(h);
      if (i < 0) i = headsigns.push(h) - 1;
      return i;
    };
    const patterns: string[][] = [];
    const patternKeys = new Map<string, number>();
    const tripRows: CatTrip[] = [];
    for (const t of rTrips) {
      const sIdx = svcIndex.get(t.service_id);
      if (sIdx === undefined) continue;
      const sts = byTrip.get(t.trip_id)!.filter((st) => st.departure_time || st.arrival_time);
      if (sts.length < 2) continue;
      const ids = sts.map((st) => st.stop_id);
      const key = ids.join(",");
      let p = patternKeys.get(key);
      if (p === undefined) {
        p = patterns.push(ids) - 1;
        patternKeys.set(key, p);
      }
      const dirWord = t.trip_headsign?.trim();
      const via = t.shape_id ? shapeLabel(t.shape_id) : "";
      const h = hIndex([dirWord, via].filter(Boolean).join(" · ") || r.route_long_name || r.route_short_name);
      tripRows.push([sIdx, h, p, ...sts.map((st) => toSec(st.departure_time || st.arrival_time))]);
    }
    tripRows.sort((x, y) => x[3] - y[3]);
    schedRoutes[r.route_id] = { headsigns, patterns, trips: tripRows };

    const shapeIds = [...new Set(rTrips.map((t) => t.shape_id).filter(Boolean))];
    const paths = shapeIds.map(shapePath).filter((p) => p.length >= 2).map((p) => simplifyPath(p));
    const short = r.route_short_name?.trim() || r.route_id;
    const long = r.route_long_name?.trim() ?? "";
    // "Route 7" + "Emmet St/Seminole Trail"; the Trolley is just "Trolley".
    const name = /^\d+$/.test(short) ? `Route ${short}` : long || short;
    lines.push({
      id: `cat-${r.route_id}`,
      agency: "cat",
      sourceRouteId: r.route_id,
      name,
      shortName: short,
      ...(long && long !== name ? { variant: long } : {}),
      color: normColor(r.route_color, "#475569"),
      paths,
      stops: order.map((id) => {
        const s = stopById.get(id)!;
        return { id, name: s.stop_name.trim(), lat: round5(Number(s.stop_lat)), lon: round5(Number(s.stop_lon)) };
      }),
    });
  }
  return { lines, schedule: { serviceIds, services, routes: schedRoutes } };
}

// ---------------------------------------------------------------------------------------
// Schedule lookups

export interface ScheduledDeparture {
  /** Seconds after local midnight today (may be negative/over 86400 for adjacent days). */
  sec: number;
  headsign: string;
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8) + days));
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** Does this service run on this local date (YYYYMMDD) / weekday (0 = Sunday)? */
export function serviceRunsOn(s: CatService, ymd: string, dayOfWeek: number): boolean {
  if (s.removed.includes(ymd)) return false;
  if (s.added.includes(ymd)) return true;
  return s.days.includes(dayOfWeek) && ymd >= s.startDate && ymd <= s.endDate;
}

/**
 * The next `limit` scheduled departures at a stop at or after local time `nowSec` on
 * `ymd` / `dayOfWeek`, looking from yesterday's after-midnight trips through tomorrow.
 */
export function nextDepartures(
  schedule: CatSchedule,
  routeId: string,
  stopId: string,
  now: { ymd: string; dayOfWeek: number; sec: number },
  limit = 3,
): ScheduledDeparture[] {
  const route = schedule.routes[routeId];
  if (!route) return [];
  const out: ScheduledDeparture[] = [];
  for (const offset of [-1, 0, 1]) {
    const ymd = addDaysYmd(now.ymd, offset);
    const dow = (now.dayOfWeek + offset + 7) % 7;
    const running = schedule.services.map((s) => serviceRunsOn(s, ymd, dow));
    for (const trip of route.trips) {
      if (!running[trip[0]]) continue;
      const pattern = route.patterns[trip[2]];
      // Not the last stop: that one is drop-off only.
      for (let k = 0; k < pattern.length - 1; k++) {
        if (pattern[k] !== stopId) continue;
        const sec = trip[3 + k] + offset * 86400;
        if (sec >= now.sec) out.push({ sec, headsign: route.headsigns[trip[1]] });
      }
    }
  }
  return out.sort((a, b) => a.sec - b.sec).slice(0, limit);
}

/** A scheduled CAT trip running in a time window, with absolute times at each stop. */
export interface ScheduledTrip {
  routeId: string;
  headsign: string;
  /** Unique within the window, e.g. "7:20261130:12". */
  key: string;
  calls: { stopId: string; at: number }[];
}

/**
 * Trips of a route with any stop time in [fromMs, toMs]. `localMidnightMs(ymd)` turns a
 * service date into the epoch ms of its local midnight.
 */
export function tripsInWindow(
  schedule: CatSchedule,
  routeId: string,
  nowMs: number,
  windowMs: number,
  localMidnightMs: (ymd: string) => number,
): ScheduledTrip[] {
  const route = schedule.routes[routeId];
  if (!route) return [];
  const now = charlottesvilleNow(nowMs);
  const out: ScheduledTrip[] = [];
  for (const offset of [-1, 0, 1]) {
    const ymd = addDaysYmd(now.ymd, offset);
    const dow = (now.dayOfWeek + offset + 7) % 7;
    const running = schedule.services.map((s) => serviceRunsOn(s, ymd, dow));
    const midnight = localMidnightMs(ymd);
    route.trips.forEach((trip, i) => {
      if (!running[trip[0]]) return;
      const times = trip.slice(3);
      const first = midnight + times[0] * 1000;
      const last = midnight + times[times.length - 1] * 1000;
      if (last < nowMs || first > nowMs + windowMs) return;
      const pattern = route.patterns[trip[2]];
      out.push({
        routeId,
        headsign: route.headsigns[trip[1]],
        key: `${routeId}:${ymd}:${i}`,
        calls: pattern.map((stopId, k) => ({ stopId, at: midnight + times[k] * 1000 })),
      });
    });
  }
  return out.sort((a, b) => a.calls[0].at - b.calls[0].at);
}

/** Epoch ms of local midnight (America/New_York) at the start of a YYYYMMDD date. */
export function charlottesvilleMidnight(ymd: string): number {
  // Start from UTC midnight, then correct by the local offset at that moment (DST-safe for
  // midnight, which never falls in a DST transition in the US).
  const utc = Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8));
  for (const guessH of [5, 4]) {
    const t = utc + guessH * 3600_000;
    const n = charlottesvilleNow(t);
    if (n.ymd === ymd && n.sec === 0) return t;
  }
  const n = charlottesvilleNow(utc + 5 * 3600_000);
  return utc + 5 * 3600_000 - n.sec * 1000 + (n.ymd === ymd ? 0 : 86400_000);
}

const localParts = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Charlottesville local date / weekday / seconds after midnight for an instant. */
export function charlottesvilleNow(epochMs: number): { ymd: string; dayOfWeek: number; sec: number } {
  const p = Object.fromEntries(localParts.formatToParts(new Date(epochMs)).map((x) => [x.type, x.value]));
  return {
    ymd: `${p.year}${p.month}${p.day}`,
    dayOfWeek: WEEKDAYS.indexOf(p.weekday),
    sec: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second),
  };
}
