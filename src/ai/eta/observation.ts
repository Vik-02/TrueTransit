import { route } from "@/lib/route";
import type { GpsFix } from "@/lib/sim/engine";

/**
 * What a predictor can legitimately know about a vehicle: only its GPS fix history.
 * (Not the simulator's hidden state such as planned dwell or extended-hold duration.)
 */
export interface VehicleObservation {
  vehicleId: string;
  /** Position along loop from the last GPS fix (m). */
  s: number;
  /** Seconds since the last GPS fix. */
  freshnessSec: number;
  /** Reported speed in the last fix (m/s). */
  fixSpeed: number;
  /** Average speed over the last ~60 s of fixes (m/s). */
  avgSpeed60: number;
  /** How long the vehicle has been stationary (s), 0 if moving. */
  stationarySec: number;
  /** Stop the vehicle is stationary at, if within 30 m of one. */
  stationaryStop: number | null;
  lastFixT: number;
}

const STATIONARY_RADIUS_M = 8;

export function observe(vehicleId: string, fixes: GpsFix[], now: number): VehicleObservation | null {
  if (fixes.length === 0) return null;
  const last = fixes[fixes.length - 1];

  // Average speed across the fixes in the last 60 s (distance travelled / elapsed).
  let i0 = fixes.length - 1;
  while (i0 > 0 && last.t - fixes[i0 - 1].t <= 60) i0--;
  let dist = 0;
  for (let i = i0 + 1; i < fixes.length; i++) dist += route.forwardDistance(fixes[i - 1].s, fixes[i].s);
  const span = last.t - fixes[i0].t;
  const avgSpeed60 = span > 0 ? dist / span : last.v;

  // Stationary duration: walk back while fixes stay within a small radius of the latest fix.
  let stationarySec = 0;
  if (last.v < 0.5) {
    let j = fixes.length - 1;
    while (j > 0) {
      const d = Math.min(
        route.forwardDistance(fixes[j - 1].s, last.s),
        route.forwardDistance(last.s, fixes[j - 1].s),
      );
      if (d > STATIONARY_RADIUS_M) break;
      j--;
    }
    stationarySec = now - fixes[j].t;
  }
  const near = stationarySec > 0 ? route.stopNear(last.s, 30) : null;

  return {
    vehicleId,
    s: last.s,
    freshnessSec: Math.max(0, now - last.t),
    fixSpeed: last.v,
    avgSpeed60,
    stationarySec,
    stationaryStop: near ? near.index : null,
    lastFixT: last.t,
  };
}
