import { route } from "@/lib/route";
import { baselineEtaSec, remainingDistance } from "./baseline";
import {
  buildFeatures,
  historicalTravelSec,
  layoverOutlook,
  reportsAhead,
  historyAt,
  trafficAhead,
  type FeatureInputs,
  type LayoverOutlook,
} from "./features";
import { predictMinutes, type CalibrationBucket, type EtaModelFile } from "./mlp";
import { getActiveModel } from "./active-model";

/**
 * In-app ETA inference, from recorded Gold Line history.
 *
 *   historical = recorded segment times for this hour (starting from the GTFS schedule)
 *                + expected driver breaks on the way
 *   learned    = historical + a correction learned continuously from recorded arrivals
 *
 * The learned correction is shown only once the server has found it more accurate than the
 * historical estimate on held-out recorded trips; otherwise the historical estimate is shown.
 * If the model cannot be evaluated at all, the speed–distance formula is the fallback.
 */

export type PredictionMethod = "learned" | "historical" | "baseline-fallback";
export type Confidence = "high" | "medium" | "low";
export type DelayStatus = "on-time" | "minor-delay" | "delayed";

export interface EtaPrediction {
  vehicleId: string;
  stopIndex: number;
  /** Seconds from now until arrival (displayed value). */
  etaSec: number;
  lowSec: number;
  highSec: number;
  method: PredictionMethod;
  fallbackReason: string | null;
  confidence: Confidence;
  confidenceReasons: string[];
  /** Historical estimate + learned correction, when a learned model is in use. */
  learnedSec: number | null;
  /** Published GTFS schedule times + expected breaks (what the history table started from). */
  scheduleSec: number;
  baselineSec: number;
  /** Historical estimate: recorded segment times + expected layover rests. */
  typicalSec: number;
  /** Driver layover info: resting now, and rests expected before reaching the stop. */
  layover: LayoverOutlook;
  delaySec: number;
  delayStatus: DelayStatus;
  trafficAhead: number;
  /** Recent rider reports on this trip (shown as notes; not a model input). */
  reportsMatched: number;
  remainingM: number;
  stopsAway: number;
  boarding: boolean;
  freshnessSec: number;
  lastFixT: number;
}

const MAX_BUS_SPEED = 14; // m/s; an ETA can never be faster than this.

function bucketFor(calibration: CalibrationBucket[], minutes: number) {
  return calibration.find((c) => minutes <= c.maxMin) ?? calibration[calibration.length - 1];
}

/** Learned travel time (s): the historical estimate plus the model's correction. */
function learnedSec(model: EtaModelFile, inp: FeatureInputs, typicalSec: number): number {
  const y = predictMinutes(model, buildFeatures(inp));
  return model.target === "residual-typical" ? typicalSec + y * 60 : y * 60;
}

export function predictArrival(inp: FeatureInputs, opts: { useLearnedModel: boolean }): EtaPrediction {
  const { obs, targetStop } = inp;
  const bundle = getActiveModel();
  const table = inp.table ?? bundle.table;
  const hist = historyAt(inp.now, table);
  const remainingM = remainingDistance(obs.s, targetStop);
  const baselineSec = baselineEtaSec(obs, targetStop);
  const layover = layoverOutlook(obs, targetStop, inp.now, inp.fleet, hist);
  const breakSec = layover.currentWaitSec + layover.aheadWaitSec;
  const typicalSec = historicalTravelSec(obs.s, targetStop, hist.segs) + breakSec;
  const scheduleSec = historicalTravelSec(obs.s, targetStop, table.schedule) + breakSec;
  const boarding = obs.stationaryStop === targetStop && obs.stationarySec > 0;
  const physicalMin = Math.max(0, remainingM / MAX_BUS_SPEED - obs.freshnessSec);

  let method: PredictionMethod = "historical";
  let fallbackReason: string | null = null;
  let learned: number | null = null;

  if (opts.useLearnedModel && bundle.residual) {
    try {
      const m = learnedSec(bundle.residual, { ...inp, table }, typicalSec);
      if (!Number.isFinite(m)) throw new Error("non-finite output");
      learned = Math.max(physicalMin, m);
      method = "learned";
    } catch (e) {
      fallbackReason = `Learned model failed (${(e as Error).message}); showing the historical estimate`;
    }
  }
  if (method === "historical" && !Number.isFinite(typicalSec)) {
    method = "baseline-fallback";
    fallbackReason = "Historical times unavailable";
  }

  const shownSec = method === "learned" ? learned! : method === "historical" ? typicalSec : baselineSec;
  const etaSec = boarding ? 0 : Math.max(physicalMin, shownSec);

  // Uncertainty band: error quantiles of the shown estimate on held-out recorded trips,
  // or a coarse heuristic until enough trips are recorded.
  const calibration = method !== "baseline-fallback" ? bundle.calibration : null;
  let lowSec: number;
  let highSec: number;
  if (calibration) {
    const b = bucketFor(calibration, etaSec / 60);
    lowSec = etaSec + b.q10 * 60;
    highSec = etaSec + b.q90 * 60;
  } else {
    lowSec = etaSec * 0.8 - 30;
    highSec = etaSec * 1.3 + 60;
  }
  // Stale GPS widens the band: the bus may have moved since the last fix.
  if (obs.freshnessSec > 15) {
    lowSec -= obs.freshnessSec * 0.5;
    highSec += obs.freshnessSec * 0.5;
  }
  lowSec = Math.max(physicalMin, Math.min(lowSec, etaSec));
  highSec = Math.max(highSec, etaSec + 30);
  if (boarding) {
    lowSec = 0;
    highSec = 0;
  }

  const confidenceReasons: string[] = [];
  const width = highSec - lowSec;
  let score = 0;
  if (width > 5 * 60) {
    score += 2;
    confidenceReasons.push("Wide historical error at this horizon");
  } else if (width > 2.5 * 60) {
    score += 1;
    confidenceReasons.push("Moderate error at this horizon");
  }
  if (obs.freshnessSec > 60) {
    score += 2;
    confidenceReasons.push(`GPS update ${Math.round(obs.freshnessSec)}s old`);
  } else if (obs.freshnessSec > 20) {
    score += 1;
    confidenceReasons.push(`GPS update ${Math.round(obs.freshnessSec)}s old`);
  }
  const unusualStop = layover.currentStop !== null ? layover.overdueSec > 120 : obs.stationarySec > 150;
  if (unusualStop && !boarding) {
    score += 2;
    confidenceReasons.push(layover.currentStop !== null ? "Bus still parked after its expected departure" : "Bus stationary longer than usual");
  }
  if (table.recorded.segments === 0) {
    score += 1;
    confidenceReasons.push("No recorded trips yet: based on the published schedule");
  }
  if (method === "baseline-fallback") {
    score += 1;
    confidenceReasons.push("Using fallback formula");
  }
  const confidence: Confidence = boarding ? "high" : score >= 3 ? "low" : score >= 1 ? "medium" : "high";

  const delaySec = etaSec - typicalSec;
  const delayStatus: DelayStatus = delaySec > 240 ? "delayed" : delaySec > 90 ? "minor-delay" : "on-time";
  const reports = reportsAhead(obs, targetStop, inp.reports, inp.now);

  return {
    vehicleId: obs.vehicleId,
    stopIndex: targetStop,
    etaSec,
    lowSec,
    highSec,
    method,
    fallbackReason,
    confidence,
    confidenceReasons,
    learnedSec: learned,
    scheduleSec,
    baselineSec,
    typicalSec,
    layover,
    delaySec,
    delayStatus,
    trafficAhead: trafficAhead(obs.s, targetStop, inp.ctx),
    reportsMatched: reports.matched.length,
    remainingM,
    stopsAway: route.stopsBetween(obs.s, targetStop).length + 1,
    boarding,
    freshnessSec: obs.freshnessSec,
    lastFixT: obs.lastFixT,
  };
}
