/**
 * Static GTFS helpers for UVA's public feed (published through TransLoc, listed on
 * Transitland as f-university~of~virginia). The feed is a schedule only: stops, route
 * shape, service days and hours. It has no live vehicle positions.
 *
 * Pure functions over the feed's text files so they are easy to test; the download
 * and file writing live in scripts/import-gtfs.ts.
 */

export type GtfsFiles = Record<string, string>;
type LatLon = [number, number];

/** Minimal CSV parser (quoted fields, CRLF) returning one object per row. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== "")) rows.push(row);
  const [head, ...body] = rows;
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

const table = (files: GtfsFiles, name: string) => {
  const text = files[name];
  if (text === undefined) throw new Error(`GTFS feed has no ${name}`);
  return parseCsv(text);
};

const R_EARTH = 6371000;
const rad = (x: number) => (x * Math.PI) / 180;
function haversine(a: LatLon, b: LatLon): number {
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

/** Projection of p onto segment a-b in a local flat frame: fraction along, point, offset (m). */
function projectOnSegment(p: LatLon, a: LatLon, b: LatLon) {
  const kx = 111_320 * Math.cos(rad(p[0]));
  const ky = 111_320;
  const ax = (a[1] - p[1]) * kx;
  const ay = (a[0] - p[0]) * ky;
  const dx = (b[1] - a[1]) * kx;
  const dy = (b[0] - a[0]) * ky;
  const len2 = dx * dx + dy * dy;
  const u = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
  const point: LatLon = [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1])];
  return { u, point, offsetM: Math.hypot(ax + u * dx, ay + u * dy) };
}

const round6 = (p: LatLon): LatLon => [+p[0].toFixed(6), +p[1].toFixed(6)];

export interface ImportedStop {
  name: string;
  gtfsStopId: string;
  lat: number;
  lon: number;
  distanceAlongM: number;
  /** Distance from the stop to the route shape (m). */
  offsetM: number;
}

export interface ImportedRoute {
  routeId: string;
  shapeId: string;
  /** Closed loop starting at the first stop. */
  path: LatLon[];
  lengthM: number;
  stops: ImportedStop[];
}

/**
 * The route's official shape and stop coordinates, with stops in `stopOrder` (the
 * app's names). The loop is rotated to start at the first stop; each stop is placed
 * along the shape searching forward from the previous one, so stops on the opposite
 * side of a two-way street land on the right carriageway.
 */
export function extractRoute(files: GtfsFiles, routeId: string, stopOrder: string[]): ImportedRoute {
  const trips = table(files, "trips.txt").filter((t) => t.route_id === routeId);
  if (!trips.length) throw new Error(`No trips for route ${routeId}`);
  const counts = new Map<string, number>();
  for (const t of trips) if (t.shape_id) counts.set(t.shape_id, (counts.get(t.shape_id) ?? 0) + 1);
  const shapeId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!shapeId) throw new Error(`Route ${routeId} has no shape`);
  const ring: LatLon[] = table(files, "shapes.txt")
    .filter((p) => p.shape_id === shapeId)
    .sort((a, b) => Number(a.shape_pt_sequence) - Number(b.shape_pt_sequence))
    .map((p) => [Number(p.shape_pt_lat), Number(p.shape_pt_lon)]);
  if (haversine(ring[0], ring[ring.length - 1]) > 1) ring.push(ring[0]);

  const byName = new Map(table(files, "stops.txt").map((s) => [s.stop_name, s]));
  const raw = stopOrder.map((name) => {
    const s = byName.get(name);
    if (!s) throw new Error(`Stop "${name}" not found in GTFS stops.txt`);
    return { name, gtfsStopId: s.stop_id, pos: [Number(s.stop_lat), Number(s.stop_lon)] as LatLon };
  });

  // Rotate the ring so it starts at the first stop's projection.
  let best = { i: 0, point: ring[0], offsetM: Infinity };
  for (let i = 0; i < ring.length - 1; i++) {
    const p = projectOnSegment(raw[0].pos, ring[i], ring[i + 1]);
    if (p.offsetM < best.offsetM) best = { i, point: p.point, offsetM: p.offsetM };
  }
  const rotated: LatLon[] = [best.point, ...ring.slice(best.i + 1), ...ring.slice(1, best.i + 1), best.point];
  const path: LatLon[] = [];
  for (const p of rotated.map(round6)) if (!path.length || haversine(path[path.length - 1], p) > 0.01) path.push(p);
  if (haversine(path[0], path[path.length - 1]) > 0.01) path.push(path[0]);
  else path[path.length - 1] = path[0];

  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + haversine(path[i - 1], path[i]));
  const lengthM = cum[cum.length - 1];

  let prev = 0;
  const stops = raw.map((s, k) => {
    if (k === 0) return { name: s.name, gtfsStopId: s.gtfsStopId, lat: s.pos[0], lon: s.pos[1], distanceAlongM: 0, offsetM: +best.offsetM.toFixed(1) };
    // All placements ahead of the previous stop; take the closest to the shape, and among
    // near-ties (within 15 m) the one reached first, i.e. the carriageway the bus uses next.
    const ahead: { along: number; offsetM: number }[] = [];
    for (let i = 0; i < path.length - 1; i++) {
      const p = projectOnSegment(s.pos, path[i], path[i + 1]);
      const along = cum[i] + p.u * (cum[i + 1] - cum[i]);
      if (along >= prev) ahead.push({ along, offsetM: p.offsetM });
    }
    if (!ahead.length) throw new Error(`Stop "${s.name}" cannot be placed after the previous stop`);
    const minOffset = Math.min(...ahead.map((a) => a.offsetM));
    const pick = ahead.filter((a) => a.offsetM <= minOffset + 15).reduce((a, b) => (b.along < a.along ? b : a));
    prev = pick.along;
    return { name: s.name, gtfsStopId: s.gtfsStopId, lat: s.pos[0], lon: s.pos[1], distanceAlongM: Math.round(pick.along), offsetM: +pick.offsetM.toFixed(1) };
  });
  return { routeId, shapeId, path, lengthM: Math.round(lengthM), stops };
}

export interface ServiceWindow {
  serviceId: string;
  /** Weekdays served, 0 = Sunday. */
  days: number[];
  startDate: string;
  endDate: string;
  /** First and last scheduled times, seconds after midnight. */
  start: number;
  end: number;
}

export interface GoldSchedule {
  routeId: string;
  windows: ServiceWindow[];
  source?: string;
  retrievedAt?: string;
}

const toSec = (t: string) => {
  const [h, m, s] = t.split(":").map(Number);
  return h * 3600 + m * 60 + (s || 0);
};
const CAL_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/**
 * Service days and first/last times per service pattern, from frequencies.txt (or
 * stop_times.txt for trips without frequencies) and calendar.txt. Exceptions in
 * calendar_dates.txt are not applied.
 */
export function extractServiceWindows(files: GtfsFiles, routeId: string): GoldSchedule {
  const trips = table(files, "trips.txt").filter((t) => t.route_id === routeId);
  const serviceOf = new Map(trips.map((t) => [t.trip_id, t.service_id]));
  const spans = new Map<string, { start: number; end: number }>();
  const extend = (serviceId: string, start: number, end: number) => {
    const cur = spans.get(serviceId);
    spans.set(serviceId, cur ? { start: Math.min(cur.start, start), end: Math.max(cur.end, end) } : { start, end });
  };
  const freqTrips = new Set<string>();
  for (const f of files["frequencies.txt"] ? table(files, "frequencies.txt") : []) {
    const sid = serviceOf.get(f.trip_id);
    if (!sid) continue;
    freqTrips.add(f.trip_id);
    extend(sid, toSec(f.start_time), toSec(f.end_time));
  }
  for (const st of table(files, "stop_times.txt")) {
    const sid = serviceOf.get(st.trip_id);
    if (!sid || freqTrips.has(st.trip_id) || !st.arrival_time) continue;
    extend(sid, toSec(st.arrival_time), toSec(st.departure_time || st.arrival_time));
  }
  const calendar = new Map(table(files, "calendar.txt").map((c) => [c.service_id, c]));
  const windows: ServiceWindow[] = [...spans.entries()]
    .filter(([sid]) => calendar.has(sid))
    .map(([serviceId, span]) => {
      const c = calendar.get(serviceId)!;
      return {
        serviceId,
        days: CAL_DAYS.map((d, i) => (c[d] === "1" ? i : -1)).filter((i) => i >= 0),
        startDate: c.start_date,
        endDate: c.end_date,
        start: span.start,
        end: span.end,
      };
    })
    .sort((a, b) => a.serviceId.localeCompare(b.serviceId));
  return { routeId, windows };
}

export interface ServiceStatus {
  inService: boolean;
  /** The window currently running, if any. */
  current: ServiceWindow | null;
  /** Next scheduled start, within the coming week; null if none. */
  next: { dayOfWeek: number; start: number; ymd: string } | null;
}

export function addDays(ymd: string, days: number): string {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8) + days));
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** Is the route scheduled to run at this local weekday / time / date (YYYYMMDD)? */
export function serviceStatus(schedule: GoldSchedule, dayOfWeek: number, secondsOfDay: number, ymd: string): ServiceStatus {
  const runsOn = (w: ServiceWindow, dow: number, date: string) => w.days.includes(dow) && date >= w.startDate && date <= w.endDate;
  const current = schedule.windows.find((w) => runsOn(w, dayOfWeek, ymd) && secondsOfDay >= w.start && secondsOfDay < w.end) ?? null;
  let next: ServiceStatus["next"] = null;
  for (let k = 0; k <= 7 && !next; k++) {
    const date = addDays(ymd, k);
    const dow = (dayOfWeek + k) % 7;
    const starts = schedule.windows
      .filter((w) => runsOn(w, dow, date) && (k > 0 || w.start > secondsOfDay))
      .map((w) => w.start)
      .sort((a, b) => a - b);
    if (starts.length) next = { dayOfWeek: dow, start: starts[0], ymd: date };
  }
  return { inService: current !== null, current, next: current ? null : next };
}

export interface ScheduledSegments {
  /**
   * Scheduled seconds from arriving at stop i to arriving at stop i+1 (wrapping to stop 0),
   * normal dwell at stop i included. Same shape as the learned segment table.
   */
  meanSec: number[];
  /** Where each segment's time came from: a timed GTFS stop pair, or the line's scheduled pace × distance. */
  basis: ("gtfs-pair" | "gtfs-pace")[];
  /** Scheduled moving pace on this route (s per metre) and dwell per stop (s). */
  paceSecPerM: number;
  dwellSec: number;
  routeId: string;
}

/**
 * Scheduled stop-to-stop times from the feed's stop_times.txt. A segment whose two stops
 * appear back to back in any timed trip (any route: the Gold Line's detour stops are only
 * timed on other lines' trips) takes the median scheduled time; the rest use the route's
 * scheduled pace times the distance along the shape, plus the scheduled dwell.
 */
export function extractScheduledSegments(
  files: GtfsFiles,
  routeId: string,
  stops: { gtfsStopId: string; distanceAlongM: number }[],
  routeLengthM: number,
): ScheduledSegments {
  const routeOf = new Map(table(files, "trips.txt").map((t) => [t.trip_id, t.route_id]));
  const byTrip = new Map<string, { seq: number; arr: number; dep: number; stop: string }[]>();
  for (const st of table(files, "stop_times.txt")) {
    if (!st.arrival_time) continue;
    const list = byTrip.get(st.trip_id) ?? [];
    list.push({ seq: Number(st.stop_sequence), arr: toSec(st.arrival_time), dep: toSec(st.departure_time || st.arrival_time), stop: st.stop_id });
    byTrip.set(st.trip_id, list);
  }
  const pairs = new Map<string, number[]>();
  let routeMoveSec = 0;
  let routeDwellSec = 0;
  let routeDwellN = 0;
  const dist = new Map(stops.map((s) => [s.gtfsStopId, s.distanceAlongM]));
  let routeMoveM = 0;
  for (const [tripId, list] of byTrip) {
    list.sort((a, b) => a.seq - b.seq);
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1];
      const b = list[i];
      const sec = b.arr - a.arr;
      if (sec <= 0 || sec > 30 * 60) continue;
      const key = `${a.stop}>${b.stop}`;
      (pairs.get(key) ?? pairs.set(key, []).get(key)!).push(sec);
      if (routeOf.get(tripId) === routeId && dist.has(a.stop) && dist.has(b.stop)) {
        const d = (dist.get(b.stop)! - dist.get(a.stop)! + routeLengthM) % routeLengthM;
        if (d > 0) {
          routeMoveSec += b.arr - a.dep;
          routeMoveM += d;
          routeDwellSec += a.dep - a.arr;
          routeDwellN++;
        }
      }
    }
  }
  const paceSecPerM = routeMoveM > 0 ? routeMoveSec / routeMoveM : 1 / 6.5;
  const dwellSec = routeDwellN > 0 ? routeDwellSec / routeDwellN : 10;
  const median = (xs: number[]) => {
    const s = [...xs].sort((x, y) => x - y);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  const meanSec: number[] = [];
  const basis: ScheduledSegments["basis"] = [];
  stops.forEach((a, i) => {
    const b = stops[(i + 1) % stops.length];
    const timed = pairs.get(`${a.gtfsStopId}>${b.gtfsStopId}`);
    if (timed?.length) {
      meanSec.push(+median(timed).toFixed(1));
      basis.push("gtfs-pair");
    } else {
      const d = (b.distanceAlongM - a.distanceAlongM + routeLengthM) % routeLengthM;
      meanSec.push(+(d * paceSecPerM + dwellSec).toFixed(1));
      basis.push("gtfs-pace");
    }
  });
  return { meanSec, basis, paceSecPerM: +paceSecPerM.toFixed(4), dwellSec: +dwellSec.toFixed(1), routeId };
}
