import { route } from "@/lib/route";

/**
 * Real stop arrival / departure times from live GPS.
 *
 * Each stop has a zone of ±ZONE_M along the route. A bus "arrives" when it enters the zone
 * and "departs" when it leaves it; crossing times between two GPS reports are interpolated.
 * Both the history table (segment times) and the ETA labels use zone entry as "arrival",
 * so the small offset from the stop pole cancels out.
 */

export const ZONE_M = 30;
/** Reports further apart than this are a data gap: partial visits are dropped (s). */
export const MAX_GAP_SEC = 120;
/** Longer jumps between two reports are not trusted (m). */
const MAX_JUMP_M = 2000;
/** Moving backwards by less than this is GPS jitter, not a reversal (m). */
const JITTER_M = 40;

export interface StopEvent {
  vehicleId: string;
  stop: number;
  /** Zone entry (epoch ms). */
  arriveMs: number;
  /** Zone exit (epoch ms). */
  departMs: number;
}

interface VehicleTrack {
  tMs: number;
  s: number;
  /** Zone the bus is inside, with the entry time, if it was seen entering. */
  zone: { stop: number; enterMs: number } | null;
}

export class StopEventDetector {
  private tracks = new Map<string, VehicleTrack>();

  /**
   * Add one position (route distance `s`, epoch ms). Returns completed stop visits and
   * whether a data gap reset this bus (callers drop anything waiting on its arrival).
   */
  push(vehicleId: string, tMs: number, s: number): { events: StopEvent[]; gap: boolean } {
    const prev = this.tracks.get(vehicleId);
    if (!prev) {
      this.tracks.set(vehicleId, { tMs, s, zone: null });
      return { events: [], gap: false };
    }
    if (tMs <= prev.tMs) return { events: [], gap: false };
    const dt = (tMs - prev.tMs) / 1000;
    let d = route.forwardDistance(prev.s, s);
    if (d > route.length - JITTER_M) d = 0; // tiny step backwards: stay put
    if (dt > MAX_GAP_SEC || d > MAX_JUMP_M) {
      this.tracks.set(vehicleId, { tMs, s, zone: null });
      return { events: [], gap: true };
    }
    const events: StopEvent[] = [];
    if (d > 0) {
      for (const c of crossings(prev.s, d)) {
        const at = prev.tMs + (dt * 1000 * c.along) / d;
        if (c.kind === "enter") prev.zone = { stop: c.stop, enterMs: at };
        else if (prev.zone?.stop === c.stop) {
          events.push({ vehicleId, stop: c.stop, arriveMs: Math.round(prev.zone.enterMs), departMs: Math.round(at) });
          prev.zone = null;
        } else prev.zone = null; // left a zone we never saw it enter
      }
      prev.s = route.wrap(prev.s + d);
    }
    prev.tMs = tMs;
    return { events, gap: false };
  }

  /** Whether the bus is currently inside `stop`'s zone (arrival already happened or is happening). */
  inZone(vehicleId: string, stop: number): boolean {
    const t = this.tracks.get(vehicleId);
    if (!t) return false;
    return zoneDistance(t.s, stop) <= ZONE_M;
  }

  forget(vehicleId: string) {
    this.tracks.delete(vehicleId);
  }
}

function zoneDistance(s: number, stop: number): number {
  const p = route.stops[stop].distanceAlongM;
  return Math.min(route.forwardDistance(s, p), route.forwardDistance(p, s));
}

/** Zone boundaries crossed moving forward `d` metres from `s0`, in order of distance travelled. */
function crossings(s0: number, d: number): { stop: number; kind: "enter" | "exit"; along: number }[] {
  const out: { stop: number; kind: "enter" | "exit"; along: number }[] = [];
  for (const stop of route.stops) {
    for (const [kind, edge] of [
      ["enter", stop.distanceAlongM - ZONE_M],
      ["exit", stop.distanceAlongM + ZONE_M],
    ] as const) {
      const along = route.forwardDistance(s0, route.wrap(edge));
      if (along > 0 && along <= d) out.push({ stop: stop.index, kind, along });
    }
  }
  return out.sort((a, b) => a.along - b.along);
}
