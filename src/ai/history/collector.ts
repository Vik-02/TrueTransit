import { route, type Corridor } from "@/lib/route";
import type { TelemetryFix } from "@/services/translocPoller";
import { EtaEngine, projectToRoute, serviceClock } from "@/ai/etaEngine";
import type { VehicleObservation } from "@/ai/eta/observation";
import { StopEventDetector, type StopEvent } from "./stop-events";
import type { LabeledSample } from "./samples";

/**
 * Turns the live Gold Line feed into training data, continuously, on the server.
 *
 *  - Stop events: when each bus really arrived at and left each stop (stop-events.ts).
 *  - Labeled samples: every SAMPLE_EVERY_SEC, for each bus, a few stops further along the
 *    loop are picked and the bus's GPS state is held; when the bus arrives at that stop the
 *    real travel time becomes the label. A data gap for a bus drops its open samples, so
 *    a missed arrival can never be credited to the next lap.
 */

export const SAMPLE_EVERY_SEC = 60;
/** Stops ahead (counted from the next stop) sampled each time; rotated so all horizons get covered. */
const TARGET_OFFSETS = [0, 3, 8, 14, 21];
/** Open samples older than this are dropped (s); a loop with breaks is ~45 min. */
const MAX_OPEN_SEC = 100 * 60;
/** Only sample from fresh GPS (s). */
const MAX_FIX_AGE_SEC = 30;
const MAX_OFF_ROUTE_M = 75;

export interface CollectorContext {
  congestion: Record<Corridor, number>;
  precipitationMm: number;
}

type OpenSample = Omit<LabeledSample, "actualSec">;

export class HistoryCollector {
  private readonly engine = new EtaEngine({ maxOffRouteM: MAX_OFF_ROUTE_M });
  private readonly detector = new StopEventDetector();
  private readonly lastFixMs = new Map<string, number>();
  private readonly lastS = new Map<string, number>();
  private readonly nextSampleMs = new Map<string, number>();
  private open: OpenSample[] = [];
  private rotation = 0;

  get openSamples(): number {
    return this.open.length;
  }

  /** Feed one poll's worth of Gold Line fixes. Returns what was recorded. */
  ingest(fixes: TelemetryFix[], nowMs: number, ctx: CollectorContext): { events: StopEvent[]; samples: LabeledSample[] } {
    const events: StopEvent[] = [];
    const samples: LabeledSample[] = [];

    const fresh = fixes.filter((f) => f.timestamp > (this.lastFixMs.get(f.vehicleId) ?? -Infinity)).sort((a, b) => a.timestamp - b.timestamp);
    for (const f of fresh) {
      this.lastFixMs.set(f.vehicleId, f.timestamp);
      const p = projectToRoute(f.lat, f.lon, this.lastS.get(f.vehicleId));
      if (p.offsetM > MAX_OFF_ROUTE_M) continue;
      this.lastS.set(f.vehicleId, p.s);
      const r = this.detector.push(f.vehicleId, f.timestamp, p.s);
      if (r.gap) this.open = this.open.filter((o) => o.vehicleId !== f.vehicleId);
      for (const e of r.events) {
        events.push(e);
        const keep: OpenSample[] = [];
        for (const o of this.open) {
          if (o.vehicleId === e.vehicleId && o.targetStop === e.stop && o.tMs < e.arriveMs) {
            samples.push({ ...o, actualSec: (e.arriveMs - o.tMs) / 1000 });
          } else keep.push(o);
        }
        this.open = keep;
      }
    }
    this.engine.ingestTelemetry(fresh);

    this.open = this.open.filter((o) => nowMs - o.tMs <= MAX_OPEN_SEC * 1000);
    this.capture(nowMs, ctx);
    return { events, samples };
  }

  /** Open new samples for buses that are due one. */
  private capture(nowMs: number, ctx: CollectorContext) {
    const clock = serviceClock(nowMs);
    const fleet = this.engine.observations(clock.secondsOfDay).filter((o) => o.freshnessSec >= 0 && o.freshnessSec <= 180);
    for (const obs of fleet) {
      if (obs.freshnessSec > MAX_FIX_AGE_SEC) continue;
      if (nowMs < (this.nextSampleMs.get(obs.vehicleId) ?? 0)) continue;
      this.nextSampleMs.set(obs.vehicleId, nowMs + SAMPLE_EVERY_SEC * 1000);
      for (const stop of this.targets(obs)) {
        this.open.push({
          tMs: nowMs,
          vehicleId: obs.vehicleId,
          targetStop: stop,
          now: clock.secondsOfDay,
          weekend: clock.dayOfWeek === 0 || clock.dayOfWeek === 6,
          obs,
          fleet: fleet as VehicleObservation[],
          congestion: { ...ctx.congestion },
          precipitationMm: ctx.precipitationMm,
        });
      }
    }
  }

  private targets(obs: VehicleObservation): number[] {
    const n = route.stops.length;
    const next = route.nextStopIndex(obs.s);
    const shift = this.rotation++ % 3;
    const out: number[] = [];
    for (const off of TARGET_OFFSETS) {
      const stop = (next + off + shift) % n;
      // Already at / inside that stop's zone: its arrival has happened, not a prediction.
      if (obs.stationaryStop === stop || this.detector.inZone(obs.vehicleId, stop)) continue;
      if (!out.includes(stop)) out.push(stop);
    }
    return out;
  }
}
