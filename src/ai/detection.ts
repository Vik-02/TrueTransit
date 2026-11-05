import { expectedLayoverDeparture, route } from "@/lib/route";
import { formatClock } from "@/lib/sim/engine";
import type { VehicleObservation } from "./eta/observation";

/**
 * Extended-stop detection from GPS movement history.
 *
 * GPS alone cannot tell WHY a bus is not moving (boarding, traffic, operator
 * break, mechanical issue...). Every detection here is therefore INFERRED and
 * never labelled as a confirmed driver break.
 */

export type StationaryCategory = "normal-dwell" | "possible-extended-stop" | "scheduled-layover";

/** At a stop: anything up to this is treated as normal boarding dwell (s). */
export const EXTENDED_AT_STOP_SEC = 150;
/** Away from a stop (signal, traffic): longer threshold before flagging (s). */
export const EXTENDED_OFF_STOP_SEC = 180;
/** Minimum stationary time before we consider the bus "stopped" at all (s). */
export const MIN_STATIONARY_SEC = 10;

/** Extra time past the expected layover departure before a parked bus is flagged (s). */
export const LAYOVER_GRACE_SEC = 6 * 60;

/**
 * Known layover (driver break) points. Source: TrueTransit team field observation
 * (McDonald's stop and Runk Dining Hall), NOT an official UTS schedule, so layover
 * events are labelled "typical break point", never "confirmed".
 */
export const KNOWN_LAYOVER_STOPS: number[] = route.layoverStops;

export function classifyStationary(
  stationarySec: number,
  stopIndex: number | null,
  now = 0,
  layoverStops: number[] = KNOWN_LAYOVER_STOPS,
): StationaryCategory | null {
  if (stationarySec < MIN_STATIONARY_SEC) return null;
  if (stopIndex !== null && layoverStops.includes(stopIndex)) {
    const departT = expectedLayoverDeparture(now - stationarySec);
    return now <= departT + LAYOVER_GRACE_SEC ? "scheduled-layover" : "possible-extended-stop";
  }
  const threshold = stopIndex !== null ? EXTENDED_AT_STOP_SEC : EXTENDED_OFF_STOP_SEC;
  return stationarySec >= threshold ? "possible-extended-stop" : "normal-dwell";
}

export interface StationaryEvent {
  id: string;
  vehicleId: string;
  stopIndex: number | null;
  location: string;
  startT: number;
  /** Null while ongoing. */
  endT: number | null;
  durationSec: number;
  category: StationaryCategory;
  /** For layovers: expected departure (sim seconds) from the quarter-hour rule. */
  expectedDepartT: number | null;
  confirmed: false;
  basis: string;
}

export function locationLabel(s: number, stopIndex: number | null): string {
  if (stopIndex !== null) return route.stops[stopIndex].name;
  const next = route.stops[route.nextStopIndex(s)];
  return `Between stops, approaching ${next.name}`;
}

/** Tracks stationary episodes per vehicle and keeps a log of flagged (possible extended) ones. */
export class ExtendedStopDetector {
  private open = new Map<string, StationaryEvent>();
  log: StationaryEvent[] = [];
  private counter = 0;

  update(observations: VehicleObservation[], now: number) {
    for (const obs of observations) {
      const current = this.open.get(obs.vehicleId);
      const category = classifyStationary(obs.stationarySec, obs.stationaryStop, now);
      if (category === null) {
        if (current) {
          current.endT = now;
          this.open.delete(obs.vehicleId);
        }
        continue;
      }
      if (!current) {
        const ev: StationaryEvent = {
          id: `ev${++this.counter}`,
          vehicleId: obs.vehicleId,
          stopIndex: obs.stationaryStop,
          location: locationLabel(obs.s, obs.stationaryStop),
          startT: now - obs.stationarySec,
          endT: null,
          durationSec: obs.stationarySec,
          category,
          expectedDepartT: null,
          confirmed: false,
          basis: "",
        };
        this.open.set(obs.vehicleId, ev);
      }
      const ev = this.open.get(obs.vehicleId)!;
      ev.durationSec = obs.stationarySec;
      const wasFlagged = ev.category === "possible-extended-stop";
      ev.category = category;
      const atLayover = obs.stationaryStop !== null && KNOWN_LAYOVER_STOPS.includes(obs.stationaryStop);
      ev.expectedDepartT = atLayover ? expectedLayoverDeparture(now - obs.stationarySec) : null;
      ev.basis =
        category === "possible-extended-stop"
          ? atLayover
            ? `Still parked at a break point ${Math.round((now - ev.expectedDepartT!) / 60)} min after the expected ${formatClock(ev.expectedDepartT!)} departure. Inferred from GPS; cause unknown.`
            : `Stationary ${Math.round(obs.stationarySec)}s (${obs.stationaryStop !== null ? "at a stop" : "away from a stop"}); threshold ${
                obs.stationaryStop !== null ? EXTENDED_AT_STOP_SEC : EXTENDED_OFF_STOP_SEC
              }s. Inferred from GPS; cause unknown.`
          : category === "scheduled-layover"
            ? `Typical driver break point (team observation). Expected to leave ~${formatClock(ev.expectedDepartT!)}.`
            : "Within normal dwell time.";
      if (!wasFlagged && category === "possible-extended-stop") this.log.unshift(ev);
    }
    if (this.log.length > 50) this.log.length = 50;
  }

  /** Currently ongoing episodes (any category). */
  active(): StationaryEvent[] {
    return [...this.open.values()];
  }

  reset() {
    this.open.clear();
    this.log = [];
  }
}
