import { CORRIDORS, type Corridor } from "@/lib/route";
import type { ContextState } from "@/lib/context";
import type { VehicleObservation } from "@/ai/eta/observation";
import type { FeatureInputs } from "@/ai/eta/features";
import type { SegmentTable } from "./segment-table";

/**
 * One recorded prediction situation with its real outcome: what the GPS showed about a bus
 * at some moment, and how long it actually took to reach a stop further along the loop.
 * Raw inputs are stored (not features) so samples can be re-featurised whenever the
 * history table or the feature set changes.
 */
export interface LabeledSample {
  /** When the situation was captured (epoch ms). */
  tMs: number;
  vehicleId: string;
  targetStop: number;
  /** Charlottesville time of day at capture (s after midnight). */
  now: number;
  weekend: boolean;
  obs: VehicleObservation;
  /** Every Gold Line bus at that moment (fleet-aware break timing). */
  fleet: VehicleObservation[];
  congestion: Record<Corridor, number>;
  precipitationMm: number;
  /** Recorded truth: seconds until the bus entered the target stop's zone. */
  actualSec: number;
}

export function sampleContext(s: Pick<LabeledSample, "congestion" | "precipitationMm">): ContextState {
  return {
    traffic: { congestion: s.congestion, source: "simulated", demoBoost: 0 },
    weather: { precipitationMm: s.precipitationMm, temperatureC: 15, condition: "", source: "simulated" },
    event: { active: false, name: "", venue: "", source: "simulated" },
  };
}

export function sampleInputs(s: LabeledSample, table?: SegmentTable): FeatureInputs {
  return {
    obs: s.obs,
    targetStop: s.targetStop,
    ctx: sampleContext(s),
    now: s.now,
    weekend: s.weekend,
    reports: [],
    fleet: s.fleet,
    table,
  };
}

export function isLabeledSample(x: unknown): x is LabeledSample {
  const s = x as LabeledSample;
  return (
    !!s &&
    Number.isFinite(s.tMs) &&
    Number.isFinite(s.actualSec) &&
    s.actualSec >= 0 &&
    Number.isInteger(s.targetStop) &&
    !!s.obs &&
    Number.isFinite(s.obs.s) &&
    Array.isArray(s.fleet) &&
    !!s.congestion &&
    CORRIDORS.every((c) => Number.isFinite(s.congestion[c.id]))
  );
}
