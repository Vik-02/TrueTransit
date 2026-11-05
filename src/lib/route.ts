import goldLine from "@/data/gold-line.json";

export type LatLon = [number, number];

export interface Stop {
  id: string;
  index: number;
  name: string;
  utsRef: string | null;
  lat: number;
  lon: number;
  /** Distance from the loop origin (Massie Rd @ Copeley Apts) along the route, in metres. */
  distanceAlongM: number;
  osmNodeId: number | null;
  /** True for stops whose position is approximate (not from OSM/UTS). */
  approximate?: boolean;
  note?: string;
}

/** Traffic corridor a route segment belongs to. Used for traffic context. */
export type Corridor = "emmet" | "massie" | "grounds";

export const CORRIDORS: { id: Corridor; label: string; description: string }[] = [
  { id: "emmet", label: "Emmet St", description: "Goodwin Bridge to Ivy Rd" },
  { id: "massie", label: "Massie Rd / Arlington", description: "JPJ, North Grounds, Barracks Rd area" },
  { id: "grounds", label: "Grounds roads", description: "McCormick, Alderman, Stadium, Hereford" },
];

const R_EARTH = 6371000;
const toRad = (x: number) => (x * Math.PI) / 180;

export function haversine(a: LatLon, b: LatLon): number {
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

function bearing(a: LatLon, b: LatLon): number {
  const y = Math.sin(toRad(b[1] - a[1])) * Math.cos(toRad(b[0]));
  const x =
    Math.cos(toRad(a[0])) * Math.sin(toRad(b[0])) -
    Math.sin(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.cos(toRad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export interface RouteSegment {
  /** Segment i runs from stop i to stop i+1 (wrapping). */
  index: number;
  fromStop: number;
  toStop: number;
  startM: number;
  lengthM: number;
  corridor: Corridor;
  /** Free-flow cruising speed for a 35-ft shuttle on this segment (m/s). Modelling assumption. */
  freeFlowMps: number;
}

function corridorForStopName(name: string): Corridor {
  if (name.startsWith("Emmet St")) return "emmet";
  if (name.startsWith("Massie Rd") || name.startsWith("Arlington Blvd")) return "massie";
  return "grounds";
}

const FREE_FLOW: Record<Corridor, number> = { emmet: 10.5, massie: 9.5, grounds: 7.5 };

/**
 * Driver rest/layover points, from TrueTransit team field observation (NOT a published UTS schedule):
 * drivers usually break at the McDonald's stop and at Runk Dining Hall, then leave 5-10 min later
 * on a quarter-hour mark (:00, :15, :30, :45).
 */
export const LAYOVER_STOP_NAMES = ["Arlington Blvd @ Barracks Road Shopping Center", "Hereford Dr @ Runk Dining Hall"];
/** A quarter-hour departure is used if it falls within this window after arrival (s). */
export const LAYOVER_MIN_REST_SEC = 4 * 60;
export const LAYOVER_MAX_REST_SEC = 12 * 60;
/** Otherwise the driver rests 5-10 min (mean used for expectations). */
export const LAYOVER_TYPICAL_REST_SEC = 7.5 * 60;
export const LAYOVER_SLOT_SEC = 15 * 60;

/** Earliest quarter-hour mark at or after t (seconds after midnight). */
export function nextSlot(t: number): number {
  return Math.ceil(t / LAYOVER_SLOT_SEC - 1e-9) * LAYOVER_SLOT_SEC;
}

/**
 * Expected departure from a layover for a bus that arrived at arrivalT: the quarter-hour mark
 * if one falls 4-12 min after arrival, otherwise a typical 7.5-min rest. Shared by the
 * simulator, the model features and extended-stop detection.
 */
export function expectedLayoverDeparture(arrivalT: number): number {
  const slot = nextSlot(arrivalT + LAYOVER_MIN_REST_SEC);
  return slot - arrivalT <= LAYOVER_MAX_REST_SEC ? slot : arrivalT + LAYOVER_TYPICAL_REST_SEC;
}

/**
 * Minimum spacing between two buses leaving the same break point (s). A dispatcher-style
 * assumption shared by the simulator and the fleet-aware ETA features; not a published UTS rule.
 */
export const LAYOVER_MIN_GAP_SEC = 6 * 60;

/**
 * Expected departure when other buses are already due to leave the same break point
 * (`priorDepartures`): two buses don't take the same quarter-hour mark, and a bus waits
 * at least LAYOVER_MIN_GAP_SEC after the previous one. With no prior departures this
 * equals expectedLayoverDeparture().
 */
export function fleetLayoverDeparture(arrivalT: number, priorDepartures: number[]): number {
  let slot = nextSlot(arrivalT + LAYOVER_MIN_REST_SEC);
  while (priorDepartures.some((c) => Math.abs(c - slot) < 60)) slot += LAYOVER_SLOT_SEC;
  const depart = slot - arrivalT <= LAYOVER_MAX_REST_SEC ? slot : arrivalT + LAYOVER_TYPICAL_REST_SEC;
  const last = priorDepartures.length ? Math.max(...priorDepartures) : -Infinity;
  return Math.max(depart, last + LAYOVER_MIN_GAP_SEC);
}

/** Boarding demand weight per stop (relative). Simulation assumption, not measured ridership. */
const HIGH_DEMAND = [
  "Hereford",
  "Gooch/Dillard",
  "O-Hill",
  "Central Grounds Garage",
  "JPJ (West Entrance)",
  "Kellogg",
  "Lile-Maupin",
  "McCormick Rd Dorms",
  "Copeley",
  "Law School",
  "Barracks Road Shopping Center",
];

class GoldRoute {
  readonly path: LatLon[];
  readonly cum: number[];
  readonly length: number;
  readonly stops: Stop[];
  readonly segments: RouteSegment[];
  readonly meta = goldLine.meta;
  readonly layoverStops: number[];

  constructor() {
    this.path = goldLine.path as LatLon[];
    this.cum = [0];
    for (let i = 1; i < this.path.length; i++) {
      this.cum.push(this.cum[i - 1] + haversine(this.path[i - 1], this.path[i]));
    }
    this.length = this.cum[this.cum.length - 1];
    this.stops = goldLine.stops as Stop[];
    this.layoverStops = this.stops.filter((s) => LAYOVER_STOP_NAMES.some((n) => s.name.includes(n))).map((s) => s.index);
    this.segments = this.stops.map((s, i) => {
      const next = this.stops[(i + 1) % this.stops.length];
      const corridor = corridorForStopName(s.name);
      return {
        index: i,
        fromStop: i,
        toStop: next.index,
        startM: s.distanceAlongM,
        lengthM: this.forwardDistance(s.distanceAlongM, next.distanceAlongM) || this.length,
        corridor,
        freeFlowMps: FREE_FLOW[corridor],
      };
    });
  }

  wrap(s: number): number {
    return ((s % this.length) + this.length) % this.length;
  }

  /** Distance travelling forward along the loop from position a to position b (0..length). */
  forwardDistance(a: number, b: number): number {
    return this.wrap(b - a);
  }

  pointAt(sRaw: number): { lat: number; lon: number; heading: number } {
    const s = this.wrap(sRaw);
    let lo = 0;
    let hi = this.cum.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] <= s) lo = mid;
      else hi = mid;
    }
    const a = this.path[lo];
    const b = this.path[hi];
    const segLen = this.cum[hi] - this.cum[lo] || 1;
    const t = (s - this.cum[lo]) / segLen;
    return {
      lat: a[0] + (b[0] - a[0]) * t,
      lon: a[1] + (b[1] - a[1]) * t,
      heading: bearing(a, b),
    };
  }

  /** Index of the segment containing position s. */
  segmentAt(sRaw: number): RouteSegment {
    const s = this.wrap(sRaw);
    for (let i = this.segments.length - 1; i >= 0; i--) {
      if (s >= this.segments[i].startM) return this.segments[i];
    }
    return this.segments[this.segments.length - 1];
  }

  /** The next stop strictly ahead of position s (with a small tolerance so a bus at a stop targets the following one). */
  nextStopIndex(sRaw: number, tolerance = 1): number {
    const s = this.wrap(sRaw);
    for (const stop of this.stops) {
      if (stop.distanceAlongM > s + tolerance) return stop.index;
    }
    return 0;
  }

  /** Stops strictly between position s and target stop (exclusive), in travel order. */
  stopsBetween(sRaw: number, targetStop: number): number[] {
    const out: number[] = [];
    let i = this.nextStopIndex(sRaw);
    let guard = 0;
    while (i !== targetStop && guard++ < this.stops.length) {
      out.push(i);
      i = (i + 1) % this.stops.length;
    }
    return out;
  }

  isLayover(stopIndex: number): boolean {
    return this.layoverStops.includes(stopIndex);
  }

  demandWeight(stopIndex: number): number {
    const name = this.stops[stopIndex].name;
    return HIGH_DEMAND.some((k) => name.includes(k)) ? 1.6 : 0.6;
  }

  /** Nearest stop to a point on the route, within maxM metres along the route. */
  stopNear(sRaw: number, maxM = 30): Stop | null {
    const s = this.wrap(sRaw);
    let best: Stop | null = null;
    let bestD = maxM;
    for (const stop of this.stops) {
      const d = Math.min(this.forwardDistance(s, stop.distanceAlongM), this.forwardDistance(stop.distanceAlongM, s));
      if (d <= bestD) {
        bestD = d;
        best = stop;
      }
    }
    return best;
  }
}

export const route = new GoldRoute();
export type { GoldRoute };
