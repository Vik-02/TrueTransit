/**
 * The whole network at once: stations shared by several lines, upcoming arrivals at a
 * station, and a small trip planner (direct rides and one-transfer trips, with short walks).
 *
 * Pure functions over the line catalog and "runs" (one bus or scheduled trip each, with
 * its upcoming time at each stop), so the same logic works for TrueTransit's live ETAs
 * and CAT's timetable.
 */
import type { LatLon, TransitLine } from "./lines";

// ---------------------------------------------------------------------------------------
// Geometry

const R_EARTH = 6371000;
export function distanceM(a: LatLon, b: LatLon): number {
  const r = (x: number) => (x * Math.PI) / 180;
  const dLat = r(b[0] - a[0]);
  const dLon = r(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

/** Walking pace with a detour factor for street layout (straight-line metres -> seconds). */
export const WALK_MPS = 1.3;
export const WALK_DETOUR = 1.25;
export const walkSec = (m: number) => Math.round((m * WALK_DETOUR) / WALK_MPS);

/** Stops of different lines closer than this are treated as one station. */
export const SAME_STATION_M = 20;
/** Furthest walk between stations when transferring. */
export const TRANSFER_WALK_M = 200;
/** Furthest walk to or from a station at the start or end of a trip. */
export const ACCESS_WALK_M = 500;
/** Furthest walk from a chosen stop to another stop (e.g. a line that skips it). */
export const STATION_ACCESS_WALK_M = 400;
/** Minimum time to make a transfer, on top of the walk. */
export const TRANSFER_BUFFER_SEC = 60;

// ---------------------------------------------------------------------------------------
// Stations

export interface StationMember {
  lineId: string;
  stopId: string;
}

export interface Station {
  id: string;
  name: string;
  lat: number;
  lon: number;
  members: StationMember[];
  /** Lines serving this station, in catalog order. */
  lineIds: string[];
}

export interface Network {
  lines: TransitLine[];
  lineById: Map<string, TransitLine>;
  stations: Station[];
  stationById: Map<string, Station>;
  /** `${lineId}|${stopId}` -> station id. */
  stationOf: Map<string, string>;
  /** Stations within TRANSFER_WALK_M of each station (excluding itself), with walk seconds. */
  nearby: Map<string, { stationId: string; walkSec: number }[]>;
  /** Scheduled lap time (s) of loop lines with known segment times. */
  lapSec: Map<string, number>;
}

export const memberKey = (lineId: string, stopId: string) => `${lineId}|${stopId}`;

/**
 * Group every stop of every line into stations: the same RideSystems address (UTS), the
 * same GTFS stop (CAT), or any stops within SAME_STATION_M of each other.
 */
export function buildNetwork(lines: TransitLine[]): Network {
  const keys: string[] = [];
  const info: { lineId: string; stopId: string; name: string; lat: number; lon: number; agency: string; group: string }[] = [];
  for (const line of lines) {
    for (const s of line.stops) {
      keys.push(memberKey(line.id, s.id));
      info.push({
        lineId: line.id,
        stopId: s.id,
        name: s.name,
        lat: s.lat,
        lon: s.lon,
        agency: line.agency,
        group: line.agency === "uts" ? `uts:${s.addressId ?? `${line.id}:${s.id}`}` : `cat:${s.id}`,
      });
    }
  }
  const parent = keys.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  const byGroup = new Map<string, number>();
  info.forEach((m, i) => {
    const g = byGroup.get(m.group);
    if (g === undefined) byGroup.set(m.group, i);
    else union(g, i);
  });
  // Spatial grid (~100 m cells) for the proximity merge.
  const cell = (lat: number, lon: number) => `${Math.floor(lat * 1000)}:${Math.floor(lon * 800)}`;
  const grid = new Map<string, number[]>();
  info.forEach((m, i) => {
    const k = cell(m.lat, m.lon);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
  });
  info.forEach((m, i) => {
    const cy = Math.floor(m.lat * 1000);
    const cx = Math.floor(m.lon * 800);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const j of grid.get(`${cy + dy}:${cx + dx}`) ?? []) {
          if (j > i && distanceM([m.lat, m.lon], [info[j].lat, info[j].lon]) <= SAME_STATION_M) union(i, j);
        }
  });

  const groups = new Map<number, number[]>();
  info.forEach((_, i) => {
    const r = find(i);
    (groups.get(r) ?? groups.set(r, []).get(r)!).push(i);
  });
  const lineOrder = new Map(lines.map((l, i) => [l.id, i]));
  const stations: Station[] = [];
  const stationOf = new Map<string, string>();
  for (const idxs of groups.values()) {
    const members = idxs.map((i) => ({ lineId: info[i].lineId, stopId: info[i].stopId }));
    // Prefer the UTS name (riders know those), then the most common name.
    const names = idxs.map((i) => info[i]).sort((a, b) => (a.agency === b.agency ? 0 : a.agency === "uts" ? -1 : 1));
    const counts = new Map<string, number>();
    for (const n of names) counts.set(n.name, (counts.get(n.name) ?? 0) + (n.agency === "uts" ? 100 : 1));
    const name = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const lat = idxs.reduce((a, i) => a + info[i].lat, 0) / idxs.length;
    const lon = idxs.reduce((a, i) => a + info[i].lon, 0) / idxs.length;
    const id = `st:${[...idxs.map((i) => keys[i])].sort()[0]}`;
    const lineIds = [...new Set(members.map((m) => m.lineId))].sort((a, b) => lineOrder.get(a)! - lineOrder.get(b)!);
    stations.push({ id, name, lat: +lat.toFixed(6), lon: +lon.toFixed(6), members, lineIds });
    for (const m of members) stationOf.set(memberKey(m.lineId, m.stopId), id);
  }
  stations.sort((a, b) => a.name.localeCompare(b.name));
  const stationById = new Map(stations.map((s) => [s.id, s]));

  const nearby = new Map<string, { stationId: string; walkSec: number }[]>();
  for (const a of stations) {
    const list: { stationId: string; walkSec: number }[] = [];
    for (const b of stations) {
      if (a === b) continue;
      const d = distanceM([a.lat, a.lon], [b.lat, b.lon]);
      if (d <= TRANSFER_WALK_M) list.push({ stationId: b.id, walkSec: walkSec(d) });
    }
    nearby.set(a.id, list.sort((x, y) => x.walkSec - y.walkSec));
  }

  const lapSec = new Map<string, number>();
  for (const l of lines) {
    if (l.stops.length > 1 && l.stops.every((s) => typeof s.secondsToNext === "number")) {
      const lap = l.stops.reduce((a, s) => a + (s.secondsToNext ?? 0), 0);
      if (lap > 0) lapSec.set(l.id, lap);
    }
  }

  return { lines, lineById: new Map(lines.map((l) => [l.id, l])), stations, stationById, stationOf, nearby, lapSec };
}

// ---------------------------------------------------------------------------------------
// Runs and arrivals

export type RunSource = "truetransit" | "schedule";

/** One bus (live) or one scheduled trip, with its upcoming time at each stop. */
export interface Run {
  lineId: string;
  /** Unique per run, e.g. "uts-68:22" or "cat-7:7:20261130:12". */
  key: string;
  /** "Bus 12532", or undefined for scheduled trips. */
  label?: string;
  headsign?: string;
  source: RunSource;
  /** Calls in time order (epoch ms). */
  calls: { stopId: string; at: number }[];
  /**
   * Live loop runs list each stop's next pass only; a stop passed before the boarding stop
   * is reached again one lap later. Scheduled trips end at their last stop.
   */
  loop: boolean;
}

export interface StationArrival {
  at: number;
  run: Run;
  stopId: string;
}

export interface StationLineArrivals {
  line: TransitLine;
  arrivals: StationArrival[];
}

/** Upcoming arrivals at a station, grouped by line in catalog order (lines with none last). */
export function arrivalsAtStation(net: Network, stationId: string, runs: Run[], now: number, perLine = 3): StationLineArrivals[] {
  const station = net.stationById.get(stationId);
  if (!station) return [];
  const stopsByLine = new Map<string, Set<string>>();
  for (const m of station.members) (stopsByLine.get(m.lineId) ?? stopsByLine.set(m.lineId, new Set()).get(m.lineId)!).add(m.stopId);
  const out: StationLineArrivals[] = [];
  for (const lineId of station.lineIds) {
    const line = net.lineById.get(lineId);
    if (!line) continue;
    const stops = stopsByLine.get(lineId)!;
    const arrivals: StationArrival[] = [];
    for (const run of runs) {
      if (run.lineId !== lineId) continue;
      run.calls.forEach((c, k) => {
        // A scheduled trip's last stop is drop-off only.
        if (!run.loop && k === run.calls.length - 1) return;
        if (stops.has(c.stopId) && c.at >= now - 30_000) arrivals.push({ at: c.at, run, stopId: c.stopId });
      });
    }
    arrivals.sort((a, b) => a.at - b.at);
    out.push({ line, arrivals: arrivals.slice(0, perLine) });
  }
  return out.sort((a, b) => (a.arrivals.length ? 0 : 1) - (b.arrivals.length ? 0 : 1));
}

// ---------------------------------------------------------------------------------------
// Trip planning

export type Endpoint =
  | { kind: "station"; stationId: string }
  | { kind: "point"; lat: number; lon: number; label: string };

export function endpointPosition(net: Network, e: Endpoint): LatLon | null {
  if (e.kind === "point") return [e.lat, e.lon];
  const s = net.stationById.get(e.stationId);
  return s ? [s.lat, s.lon] : null;
}

export function endpointName(net: Network, e: Endpoint): string {
  return e.kind === "point" ? e.label : (net.stationById.get(e.stationId)?.name ?? "Stop");
}

/** Stations reachable on foot from an endpoint, with walk seconds (0 for the station itself). */
export function accessStations(net: Network, e: Endpoint, maxWalkM = ACCESS_WALK_M): Map<string, number> {
  const out = new Map<string, number>();
  const pos = endpointPosition(net, e);
  if (!pos) return out;
  if (e.kind === "station") out.set(e.stationId, 0);
  const radius = e.kind === "station" ? STATION_ACCESS_WALK_M : maxWalkM;
  for (const s of net.stations) {
    if (out.has(s.id)) continue;
    const d = distanceM(pos, [s.lat, s.lon]);
    if (d <= radius) out.set(s.id, walkSec(d));
  }
  return out;
}

export interface WalkLeg {
  kind: "walk";
  from: string;
  to: string;
  sec: number;
  /** For drawing: start and end positions. */
  path: [LatLon, LatLon];
}

export interface RideLeg {
  kind: "ride";
  lineId: string;
  run: Run;
  fromStationId: string;
  toStationId: string;
  fromStopId: string;
  toStopId: string;
  depart: number;
  arrive: number;
  /** Arrival includes one extra lap estimate (live loops only). */
  lapEstimate: boolean;
}

export type Leg = WalkLeg | RideLeg;

export interface TripOption {
  legs: Leg[];
  /** When to start walking (epoch ms). */
  leaveAt: number;
  arriveAt: number;
  transfers: number;
  walkSec: number;
  /** Ride departures that are live estimates vs. timetable. */
  sources: RunSource[];
}

export interface PlanResult {
  options: TripOption[];
  /** Walking the whole way, when it is short enough to be worth showing. */
  walk: { sec: number; distanceM: number } | null;
  /** No station within walking distance of the start / destination. */
  noAccessFrom: boolean;
  noAccessTo: boolean;
}

interface Alight {
  idx: number;
  at: number;
  lap: boolean;
}

/** Calls reachable after boarding `run` at call i, in ride order, with arrival time. */
function rideFrom(net: Network, run: Run, i: number): Alight[] {
  const n = run.calls.length;
  const out: Alight[] = [];
  const t0 = run.calls[i].at;
  if (!run.loop) {
    for (let j = i + 1; j < n; j++) out.push({ idx: j, at: run.calls[j].at, lap: false });
    return out;
  }
  const lap = net.lapSec.get(run.lineId) ?? estimateLapSec(run);
  for (let k = 1; k < n; k++) {
    const j = (i + k) % n;
    const c = run.calls[j];
    if (c.at > t0) out.push({ idx: j, at: c.at, lap: false });
    else if (lap) out.push({ idx: j, at: c.at + lap * 1000, lap: true });
  }
  return out.sort((a, b) => a.at - b.at);
}

function estimateLapSec(run: Run): number | null {
  const n = run.calls.length;
  if (n < 3) return null;
  const span = (run.calls[n - 1].at - run.calls[0].at) / 1000;
  return span > 0 ? Math.round((span * n) / (n - 1)) : null;
}

/**
 * Trip options from `from` to `to`, leaving no earlier than `now`: direct rides, and
 * one-transfer trips when they arrive at least 2 minutes earlier than the best direct
 * ride (or when there is none). Sorted by arrival time.
 */
export function planTrips(
  net: Network,
  runs: Run[],
  from: Endpoint,
  to: Endpoint,
  now: number,
  opts: { limit?: number; horizonMs?: number } = {},
): PlanResult {
  const limit = opts.limit ?? 5;
  const horizon = now + (opts.horizonMs ?? 2 * 3600_000);
  const origin = accessStations(net, from);
  const dest = accessStations(net, to);
  const fromPos = endpointPosition(net, from);
  const toPos = endpointPosition(net, to);
  const fromName = endpointName(net, from);
  const toName = endpointName(net, to);
  const directM = fromPos && toPos ? distanceM(fromPos, toPos) : Infinity;
  const walk = directM <= 2000 ? { sec: walkSec(directM), distanceM: Math.round(directM) } : null;
  const result: PlanResult = { options: [], walk, noAccessFrom: origin.size === 0, noAccessTo: dest.size === 0 };
  if (!origin.size || !dest.size || !fromPos || !toPos) return result;
  if (from.kind === "station" && to.kind === "station" && from.stationId === to.stationId) return result;

  const stationAt = (run: Run, idx: number) => net.stationOf.get(memberKey(run.lineId, run.calls[idx].stopId));
  const pos = (stationId: string): LatLon => {
    const s = net.stationById.get(stationId)!;
    return [s.lat, s.lon];
  };
  const walkLeg = (a: string, b: string, aPos: LatLon, bPos: LatLon, sec: number): WalkLeg => ({ kind: "walk", from: a, to: b, sec, path: [aPos, bPos] });
  const ride = (run: Run, i: number, a: Alight): RideLeg => ({
    kind: "ride",
    lineId: run.lineId,
    run,
    fromStationId: stationAt(run, i)!,
    toStationId: stationAt(run, a.idx)!,
    fromStopId: run.calls[i].stopId,
    toStopId: run.calls[a.idx].stopId,
    depart: run.calls[i].at,
    arrive: a.at,
    lapEstimate: a.lap,
  });
  const finish = (legs: Leg[], lastStationId: string, arrive: number): TripOption => {
    const tail = dest.get(lastStationId) ?? 0;
    const full = [...legs];
    if (tail > 0) full.push(walkLeg(net.stationById.get(lastStationId)!.name, toName, pos(lastStationId), toPos, tail));
    const rides = full.filter((l): l is RideLeg => l.kind === "ride");
    const walkTotal = full.filter((l): l is WalkLeg => l.kind === "walk").reduce((a, l) => a + l.sec, 0);
    const first = full[0];
    const leaveAt = first.kind === "walk" ? rides[0].depart - first.sec * 1000 : rides[0].depart;
    return {
      legs: full,
      leaveAt,
      arriveAt: arrive + tail * 1000,
      transfers: rides.length - 1,
      walkSec: walkTotal,
      sources: [...new Set(rides.map((r) => r.run.source))],
    };
  };
  const start = (stationId: string): Leg[] => {
    const w = origin.get(stationId) ?? 0;
    return w > 0 ? [walkLeg(fromName, net.stationById.get(stationId)!.name, fromPos, pos(stationId), w)] : [];
  };

  // Boarding points: calls at an origin station that you can still reach on foot.
  const boardings: { run: Run; i: number; stationId: string }[] = [];
  for (const run of runs) {
    run.calls.forEach((c, i) => {
      if (!run.loop && i === run.calls.length - 1) return;
      const st = stationAt(run, i);
      if (!st || !origin.has(st) || c.at > horizon) return;
      if (c.at < now + origin.get(st)! * 1000 - 15_000) return;
      boardings.push({ run, i, stationId: st });
    });
  }

  // Direct rides: best per run. Every stop near the destination is considered, not just
  // the first one reached: staying on to a later stop often beats getting off early and walking.
  const direct = new Map<string, TripOption>();
  for (const b of boardings) {
    for (const a of rideFrom(net, b.run, b.i)) {
      const st = stationAt(b.run, a.idx);
      if (!st || !dest.has(st) || st === b.stationId) continue;
      const opt = finish([...start(b.stationId), ride(b.run, b.i, a)], st, a.at);
      const cur = direct.get(b.run.key);
      if (!cur || opt.arriveAt < cur.arriveAt || (opt.arriveAt === cur.arriveAt && opt.walkSec < cur.walkSec)) direct.set(b.run.key, opt);
    }
  }
  const bestDirect = Math.min(...[...direct.values()].map((o) => o.arriveAt));

  // One transfer. For every run, the earliest destination arrival from each of its calls.
  const toDest = new Map<string, { run: Run; i: number; at: number; alight: Alight; destStation: string }[]>();
  for (const run of runs) {
    run.calls.forEach((c, i) => {
      if (c.at < now || c.at > horizon || (!run.loop && i === run.calls.length - 1)) return;
      const st = stationAt(run, i);
      if (!st) return;
      // Best place to get off: earliest arrival at the destination including the walk from the stop.
      let best: { alight: Alight; destStation: string; doneAt: number } | null = null;
      for (const a of rideFrom(net, run, i)) {
        const ds = stationAt(run, a.idx);
        if (!ds || !dest.has(ds) || ds === st) continue;
        const doneAt = a.at + dest.get(ds)! * 1000;
        if (!best || doneAt < best.doneAt) best = { alight: a, destStation: ds, doneAt };
      }
      if (best) (toDest.get(st) ?? toDest.set(st, []).get(st)!).push({ run, i, at: c.at, alight: best.alight, destStation: best.destStation });
    });
  }
  const transfer = new Map<string, TripOption>();
  for (const b of boardings) {
    for (const a of rideFrom(net, b.run, b.i)) {
      const x = stationAt(b.run, a.idx);
      if (!x || a.at > horizon) continue;
      if (dest.has(x)) break; // already there: a direct ride covers it
      for (const t of [{ stationId: x, walkSec: 0 }, ...(net.nearby.get(x) ?? [])]) {
        for (const second of toDest.get(t.stationId) ?? []) {
          if (second.run.lineId === b.run.lineId) continue;
          if (second.at < a.at + (t.walkSec + TRANSFER_BUFFER_SEC) * 1000) continue;
          const legs: Leg[] = [...start(b.stationId), ride(b.run, b.i, a)];
          if (t.walkSec > 0) legs.push(walkLeg(net.stationById.get(x)!.name, net.stationById.get(t.stationId)!.name, pos(x), pos(t.stationId), t.walkSec));
          legs.push(ride(second.run, second.i, second.alight));
          const opt = finish(legs, second.destStation, second.alight.at);
          const key = `${b.run.key}>${second.run.key}`;
          const cur = transfer.get(key);
          if (!cur || opt.arriveAt < cur.arriveAt) transfer.set(key, opt);
        }
      }
    }
  }

  const transfers = [...transfer.values()].filter((o) => !Number.isFinite(bestDirect) || o.arriveAt < bestDirect - 120_000);
  const all = [...direct.values(), ...transfers].sort((a, b) => a.arriveAt - b.arriveAt || a.walkSec - b.walkSec);
  // At most two options per line combination, so one busy line doesn't crowd out the rest.
  const perCombo = new Map<string, number>();
  for (const o of all) {
    const k = o.legs.filter((l): l is RideLeg => l.kind === "ride").map((l) => l.lineId).join(">");
    const n = perCombo.get(k) ?? 0;
    if (n >= 2) continue;
    perCombo.set(k, n + 1);
    result.options.push(o);
    if (result.options.length >= limit) break;
  }
  return result;
}

// ---------------------------------------------------------------------------------------
// Drawing helpers

/**
 * The part of a line's path between two of its stops, following the direction of travel:
 * of every place the path passes each stop (a shape can pass a street twice), the shortest
 * forward stretch from the first stop to the second.
 */
export function pathBetween(line: TransitLine, fromStopId: string, toStopId: string): LatLon[] {
  const a = line.stops.find((s) => s.id === fromStopId);
  const b = line.stops.find((s) => s.id === toStopId);
  if (!a || !b) return [];
  const A: LatLon = [a.lat, a.lon];
  const B: LatLon = [b.lat, b.lon];
  let best: { len: number; pts: LatLon[] } | null = null;
  for (const path of line.paths) {
    if (path.length < 2) continue;
    const cum = [0];
    for (let k = 1; k < path.length; k++) cum.push(cum[k - 1] + distanceM(path[k - 1], path[k]));
    const total = cum[cum.length - 1];
    const closed = distanceM(path[0], path[path.length - 1]) < 30;
    const candidates = (p: LatLon) => {
      const all = [];
      for (let k = 0; k < path.length - 1; k++) {
        const pr = project(p, path[k], path[k + 1]);
        all.push({ k, along: cum[k] + pr.u * (cum[k + 1] - cum[k]), point: pr.point, offset: pr.offset });
      }
      const min = Math.min(...all.map((c) => c.offset));
      return min > 120 ? [] : all.filter((c) => c.offset <= min + 25);
    };
    const ca = candidates(A);
    const cb = candidates(B);
    for (const x of ca) {
      for (const y of cb) {
        let len: number;
        let pts: LatLon[];
        if (y.along >= x.along) {
          len = y.along - x.along;
          pts = [x.point, ...path.slice(x.k + 1, y.k + 1), y.point];
        } else if (closed) {
          len = total - x.along + y.along;
          pts = [x.point, ...path.slice(x.k + 1), ...path.slice(1, y.k + 1), y.point];
        } else continue;
        const score = len + 4 * (x.offset + y.offset);
        if (!best || score < best.len) best = { len: score, pts };
      }
    }
  }
  return best ? [A, ...best.pts, B] : [A, B];
}

/** Projection of p onto segment a-b in a local flat frame. */
function project(p: LatLon, a: LatLon, b: LatLon): { u: number; point: LatLon; offset: number } {
  const kx = 111_320 * Math.cos((p[0] * Math.PI) / 180);
  const ky = 111_320;
  const ax = (a[1] - p[1]) * kx;
  const ay = (a[0] - p[0]) * ky;
  const dx = (b[1] - a[1]) * kx;
  const dy = (b[0] - a[0]) * ky;
  const len2 = dx * dx + dy * dy;
  const u = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
  return { u, point: [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1])], offset: Math.hypot(ax + u * dx, ay + u * dy) };
}
