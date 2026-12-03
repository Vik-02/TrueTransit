import type { LatLon, TransitLine } from "@/lib/lines";

/**
 * Line-agnostic route geometry for TrueTransit's all-lines ETA model: any UTS loop (its
 * TransLoc route shape and stop list) becomes a 1-D loop with stops at known distances.
 * Bus positions are projected onto it so arrivals, segment times and ETAs work the same
 * way for every line.
 */

const R = 6371000;
const rad = (x: number) => (x * Math.PI) / 180;

/** Stops further than this from the shape are placed at their nearest point anyway. */
export const MAX_OFF_ROUTE_M = 75;
/** Candidate projections within this of the nearest one are treated as equally plausible. */
const AMBIGUITY_M = 25;
/** Moving backwards by less than this is GPS jitter. */
const BACKTRACK_M = 40;
/** Fallback pace and dwell when a line has no scheduled segment times. */
const FALLBACK_MPS = 6;
const FALLBACK_DWELL_SEC = 20;

export interface Projection {
  /** Distance along the loop (m). */
  s: number;
  /** Distance from the shape (m). */
  offsetM: number;
}

export interface LineGeometry {
  lineId: string;
  /** Loop length (m), including the closing leg from the last shape point back to the first. */
  length: number;
  /** Stop positions along the loop (m), in stop order (cyclically increasing). */
  stopS: number[];
  stopIds: string[];
  /** Scheduled seconds from stop i to stop i+1 (dwell at i included). */
  scheduleSec: number[];
  forward(a: number, b: number): number;
  wrap(s: number): number;
  /** Project a GPS point; `hint` is the bus's previous position, to stay on the right leg. */
  project(lat: number, lon: number, hint?: number): Projection;
  /** Index of the stop whose segment contains `s` (last stop at or before s). */
  segmentAt(s: number): number;
}

interface Seg {
  ax: number;
  ay: number;
  dx: number;
  dy: number;
  len: number;
  s0: number;
}

export function buildGeometry(lineId: string, path: LatLon[], stops: { id: string; lat: number; lon: number; secondsToNext?: number }[]): LineGeometry | null {
  if (path.length < 2 || stops.length < 2) return null;
  const lat0 = rad(path[0][0]);
  const kx = R * Math.cos(lat0) * (Math.PI / 180);
  const ky = R * (Math.PI / 180);
  const xy = (p: LatLon) => [p[1] * kx, p[0] * ky] as const;
  const pts = path.map(xy);
  // Close the loop if the shape doesn't already end where it starts.
  const [fx, fy] = pts[0];
  const [lx, ly] = pts[pts.length - 1];
  if (Math.hypot(fx - lx, fy - ly) > 1) pts.push([fx, fy]);
  const segs: Seg[] = [];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1];
    const dx = pts[i][0] - ax;
    const dy = pts[i][1] - ay;
    const len = Math.hypot(dx, dy);
    if (len < 0.01) continue;
    segs.push({ ax, ay, dx, dy, len, s0: acc });
    acc += len;
  }
  const length = acc;
  if (length < 50) return null;
  const wrap = (s: number) => ((s % length) + length) % length;
  const forward = (a: number, b: number) => wrap(b - a);

  const candidates = (lat: number, lon: number) => {
    const [px, py] = xy([lat, lon]);
    const out: Projection[] = [];
    for (const g of segs) {
      const t = Math.max(0, Math.min(1, ((px - g.ax) * g.dx + (py - g.ay) * g.dy) / (g.len * g.len)));
      const offsetM = Math.hypot(g.ax + t * g.dx - px, g.ay + t * g.dy - py);
      out.push({ s: g.s0 + t * g.len, offsetM });
    }
    const best = Math.min(...out.map((c) => c.offsetM));
    return out.filter((c) => c.offsetM <= best + AMBIGUITY_M);
  };

  /** Among near-equal projections, the one reached first moving forward from `from`. */
  const pickForward = (cands: Projection[], from: number) => cands.reduce((a, c) => (forward(from, c.s) < forward(from, a.s) ? c : a));
  const nearest = (cands: Projection[]) => cands.reduce((a, c) => (c.offsetM < a.offsetM ? c : a));

  const stopS: number[] = [];
  for (let i = 0; i < stops.length; i++) {
    const cands = candidates(stops[i].lat, stops[i].lon);
    stopS.push(i === 0 ? nearest(cands).s : pickForward(cands, stopS[i - 1] + 1).s);
  }

  const scheduleSec = stops.map((s, i) => {
    if (typeof s.secondsToNext === "number" && s.secondsToNext > 0) return s.secondsToNext;
    const d = forward(stopS[i], stopS[(i + 1) % stops.length]) || length / stops.length;
    return d / FALLBACK_MPS + FALLBACK_DWELL_SEC;
  });

  return loopGeometry(lineId, length, stopS, stops.map((s) => s.id), scheduleSec, (lat, lon, hint) => {
    const cands = candidates(lat, lon);
    if (hint === undefined) return nearest(cands);
    return pickForward(cands, wrap(hint - BACKTRACK_M));
  });
}

/** A loop from stop positions alone (also used to replay the Gold Line's recorded history). */
export function loopGeometry(
  lineId: string,
  length: number,
  stopS: number[],
  stopIds: string[],
  scheduleSec: number[],
  project: LineGeometry["project"] = () => ({ s: 0, offsetM: Infinity }),
): LineGeometry {
  const wrap = (s: number) => ((s % length) + length) % length;
  const forward = (a: number, b: number) => wrap(b - a);
  const segmentAt = (s: number) => {
    let bestI = 0;
    let bestD = Infinity;
    stopS.forEach((p, i) => {
      const d = forward(p, s);
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    });
    return bestI;
  };
  return { lineId, length, stopS, stopIds, scheduleSec, forward, wrap, segmentAt, project };
}

export function geometryForLine(line: TransitLine): LineGeometry | null {
  if (line.agency !== "uts" || !line.paths.length) return null;
  const path = line.paths.reduce((a, p) => (p.length > a.length ? p : a), line.paths[0]);
  return buildGeometry(line.id, path, line.stops);
}
