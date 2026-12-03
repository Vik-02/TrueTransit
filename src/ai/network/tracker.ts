import type { TelemetryFix } from "@/services/translocPoller";
import { MAX_OFF_ROUTE_M, type LineGeometry } from "./geometry";

/**
 * Follows every bus on every UTS line from the live GPS feed and records what really
 * happened, the same way the Gold Line collector does (src/ai/history/collector.ts):
 *
 *  - Stop events: when each bus entered and left each stop's zone (±ZONE_M along the line).
 *  - Labeled samples: every SAMPLE_EVERY_SEC per bus, its GPS state is held for a few stops
 *    further along; when the bus reaches that stop the real travel time is the label.
 *
 * It also keeps each bus's current state (position, speed, time stopped) for live ETAs.
 */

export const ZONE_M = 30;
const MAX_GAP_SEC = 120;
const MAX_JUMP_M = 2000;
const JITTER_M = 40;
export const SAMPLE_EVERY_SEC = 60;
const TARGET_OFFSETS = [0, 2, 5, 9, 14];
const MAX_OPEN_SEC = 100 * 60;
const MAX_FIX_AGE_SEC = 30;
const STATIONARY_M = 8;
/** Bus states older than this are forgotten. */
const FORGET_SEC = 10 * 60;

export interface NetStopEvent {
  lineId: string;
  vehicleId: string;
  stop: number;
  arriveMs: number;
  departMs: number;
}

/** What the GPS showed about one bus at one moment (all a predictor may use). */
export interface BusState {
  lineId: string;
  vehicleId: string;
  /** Position along the line (m). */
  s: number;
  /** Time of the fix (epoch ms). */
  fixMs: number;
  fixSpeed: number;
  avgSpeed60: number;
  stationarySec: number;
  /** Stop whose zone the bus is inside, if any. */
  inZone: number | null;
}

export interface NetSample {
  lineId: string;
  vehicleId: string;
  tMs: number;
  targetStop: number;
  state: BusState;
  precipitationMm: number;
  /** Recorded truth: seconds until the bus entered the target stop's zone. */
  actualSec: number;
}

interface Track {
  tMs: number;
  s: number;
  zone: { stop: number; enterMs: number } | null;
  history: { tMs: number; s: number }[];
  stillSinceMs: number;
  stillS: number;
  speed: number;
}

export function zoneOf(geo: LineGeometry, s: number): number | null {
  for (let i = 0; i < geo.stopS.length; i++) {
    const p = geo.stopS[i];
    if (Math.min(geo.forward(s, p), geo.forward(p, s)) <= ZONE_M) return i;
  }
  return null;
}

/** Zone boundaries crossed moving forward `d` metres from `s0`, in travel order. */
function crossings(geo: LineGeometry, s0: number, d: number) {
  const out: { stop: number; kind: "enter" | "exit"; along: number }[] = [];
  geo.stopS.forEach((p, stop) => {
    for (const [kind, edge] of [
      ["enter", p - ZONE_M],
      ["exit", p + ZONE_M],
    ] as const) {
      const along = geo.forward(s0, geo.wrap(edge));
      if (along > 0 && along <= d) out.push({ stop, kind, along });
    }
  });
  return out.sort((a, b) => a.along - b.along);
}

export class NetworkTracker {
  private tracks = new Map<string, Track>();
  private lastFixMs = new Map<string, number>();
  private nextSampleMs = new Map<string, number>();
  private open: Omit<NetSample, "actualSec">[] = [];
  private rotation = 0;

  get openSamples() {
    return this.open.length;
  }

  /** Feed one poll of fixes for one line. Returns what was recorded. */
  ingest(geo: LineGeometry, fixes: TelemetryFix[], nowMs: number, precipitationMm = 0): { events: NetStopEvent[]; samples: NetSample[] } {
    const events: NetStopEvent[] = [];
    const samples: NetSample[] = [];
    const key = (v: string) => `${geo.lineId}|${v}`;
    const fresh = fixes.filter((f) => f.timestamp > (this.lastFixMs.get(key(f.vehicleId)) ?? -Infinity)).sort((a, b) => a.timestamp - b.timestamp);
    for (const f of fresh) {
      const k = key(f.vehicleId);
      this.lastFixMs.set(k, f.timestamp);
      const prev = this.tracks.get(k);
      const p = geo.project(f.lat, f.lon, prev?.s);
      if (p.offsetM > MAX_OFF_ROUTE_M) continue;
      const speed = typeof f.speedMps === "number" && Number.isFinite(f.speedMps) ? Math.max(0, f.speedMps) : 0;
      if (!prev || f.timestamp <= prev.tMs) {
        if (!prev) this.tracks.set(k, { tMs: f.timestamp, s: p.s, zone: null, history: [{ tMs: f.timestamp, s: p.s }], stillSinceMs: f.timestamp, stillS: p.s, speed });
        continue;
      }
      const dt = (f.timestamp - prev.tMs) / 1000;
      let d = geo.forward(prev.s, p.s);
      if (d > geo.length - JITTER_M) d = 0;
      if (dt > MAX_GAP_SEC || d > MAX_JUMP_M) {
        this.tracks.set(k, { tMs: f.timestamp, s: p.s, zone: null, history: [{ tMs: f.timestamp, s: p.s }], stillSinceMs: f.timestamp, stillS: p.s, speed });
        this.open = this.open.filter((o) => !(o.lineId === geo.lineId && o.vehicleId === f.vehicleId));
        continue;
      }
      if (d > 0) {
        for (const c of crossings(geo, prev.s, d)) {
          const at = prev.tMs + (dt * 1000 * c.along) / d;
          if (c.kind === "enter") prev.zone = { stop: c.stop, enterMs: at };
          else if (prev.zone?.stop === c.stop) {
            events.push({ lineId: geo.lineId, vehicleId: f.vehicleId, stop: c.stop, arriveMs: Math.round(prev.zone.enterMs), departMs: Math.round(at) });
            prev.zone = null;
          } else prev.zone = null;
        }
        prev.s = geo.wrap(prev.s + d);
      }
      prev.tMs = f.timestamp;
      prev.speed = speed;
      prev.history.push({ tMs: f.timestamp, s: prev.s });
      while (prev.history.length > 2 && f.timestamp - prev.history[1].tMs > 60_000) prev.history.shift();
      if (Math.min(geo.forward(prev.stillS, prev.s), geo.forward(prev.s, prev.stillS)) > STATIONARY_M) {
        prev.stillS = prev.s;
        prev.stillSinceMs = f.timestamp;
      }
    }
    // Label open samples whose target stop was just reached.
    for (const e of events) {
      const keep: typeof this.open = [];
      for (const o of this.open) {
        if (o.lineId === e.lineId && o.vehicleId === e.vehicleId && o.targetStop === e.stop && o.tMs < e.arriveMs) {
          samples.push({ ...o, actualSec: (e.arriveMs - o.tMs) / 1000 });
        } else keep.push(o);
      }
      this.open = keep;
    }
    this.open = this.open.filter((o) => nowMs - o.tMs <= MAX_OPEN_SEC * 1000);
    for (const [k, t] of this.tracks) if (k.startsWith(`${geo.lineId}|`) && nowMs - t.tMs > FORGET_SEC * 1000) this.tracks.delete(k);
    this.capture(geo, nowMs, precipitationMm);
    return { events, samples };
  }

  /** Current state of a bus on a line, if it has been tracked recently. */
  state(geo: LineGeometry, vehicleId: string, nowMs: number): BusState | null {
    const t = this.tracks.get(`${geo.lineId}|${vehicleId}`);
    if (!t || nowMs - t.tMs > FORGET_SEC * 1000) return null;
    const h0 = t.history[0];
    const span = (t.tMs - h0.tMs) / 1000;
    let dist = 0;
    for (let i = 1; i < t.history.length; i++) dist += geo.forward(t.history[i - 1].s, t.history[i].s);
    return {
      lineId: geo.lineId,
      vehicleId,
      s: t.s,
      fixMs: t.tMs,
      fixSpeed: t.speed,
      avgSpeed60: span > 0 ? dist / span : t.speed,
      stationarySec: Math.max(0, (t.tMs - t.stillSinceMs) / 1000),
      inZone: zoneOf(geo, t.s),
    };
  }

  private capture(geo: LineGeometry, nowMs: number, precipitationMm: number) {
    const n = geo.stopS.length;
    for (const [k, t] of this.tracks) {
      if (!k.startsWith(`${geo.lineId}|`)) continue;
      const vehicleId = k.slice(geo.lineId.length + 1);
      if ((nowMs - t.tMs) / 1000 > MAX_FIX_AGE_SEC) continue;
      if (nowMs < (this.nextSampleMs.get(k) ?? 0)) continue;
      const state = this.state(geo, vehicleId, nowMs);
      if (!state) continue;
      this.nextSampleMs.set(k, nowMs + SAMPLE_EVERY_SEC * 1000);
      const next = (geo.segmentAt(state.s) + 1) % n;
      const shift = this.rotation++ % 3;
      const targets = new Set<number>();
      for (const off of TARGET_OFFSETS) {
        if (off + shift >= n - 1) continue;
        const stop = (next + off + shift) % n;
        if (stop === state.inZone || stop === t.zone?.stop) continue;
        targets.add(stop);
      }
      for (const targetStop of targets) {
        this.open.push({ lineId: geo.lineId, vehicleId, tMs: nowMs, targetStop, state, precipitationMm });
      }
    }
  }
}
