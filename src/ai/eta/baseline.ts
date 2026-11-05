import { route } from "@/lib/route";
import type { VehicleObservation } from "./observation";

/** Distance from the vehicle's observed position to the target stop, always > 0 (a full loop if it is at the stop). */
export function remainingDistance(s: number, targetStop: number): number {
  const d = route.forwardDistance(s, route.stops[targetStop].distanceAlongM);
  return d < 1 ? route.length : d;
}

/**
 * Conventional speed-and-distance ETA, used as (1) the comparison baseline and
 * (2) the fallback when the neural network is unavailable.
 *
 *   ETA = remaining distance / current speed + fixed dwell per intermediate stop
 *
 * When the bus is stopped or crawling, a typical cruising speed is substituted
 * so the estimate does not explode. This approximates a simple tracker; it is
 * not a reproduction of TransLoc's proprietary algorithm.
 */
export const BASELINE_PARAMS = {
  typicalSpeedMps: 7.0,
  minUsableSpeedMps: 3.0,
  dwellPerStopSec: 20,
};

export function baselineEtaSec(obs: VehicleObservation, targetStop: number): number {
  const remaining = remainingDistance(obs.s, targetStop);
  const speed = obs.avgSpeed60 >= BASELINE_PARAMS.minUsableSpeedMps ? obs.avgSpeed60 : BASELINE_PARAMS.typicalSpeedMps;
  const stops = route.stopsBetween(obs.s, targetStop).length;
  return Math.max(0, remaining / speed + stops * BASELINE_PARAMS.dwellPerStopSec - obs.freshnessSec);
}
