import { route } from "@/lib/route";
import { baselineEtaSec, remainingDistance } from "./baseline";
import { buildFeatures, layoverOutlook, reportsAhead, trafficAhead, typicalTravelSec, type FeatureInputs, type LayoverOutlook } from "./features";
import { predictMinutes, validateModel, type EtaModelFile } from "./mlp";
import contextModelJson from "./models/eta-context.json";
import noContextModelJson from "./models/eta-nocontext.json";
import { applyGameDay, type GameDayPrediction, type GameDayRuntime } from "./gameDayModel";

/**
 * In-app ETA inference. The displayed ETA is the neural network's output
 * (context model). If the model is missing/invalid, errors, or is switched off
 * in demo controls, the baseline formula is used and labelled as a fallback.
 */

export const CONTEXT_MODEL: EtaModelFile | null = validateModel(contextModelJson) ? contextModelJson : null;
export const NO_CONTEXT_MODEL: EtaModelFile | null = validateModel(noContextModelJson) ? noContextModelJson : null;

export type PredictionMethod = "neural-net" | "baseline-fallback" | "game-day-history";
export type Confidence = "high" | "medium" | "low";
export type DelayStatus = "on-time" | "minor-delay" | "delayed";

export interface EtaPrediction {
  gameDay?: GameDayPrediction;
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
  /** Raw model outputs for transparency and comparison. */
  nnContextSec: number | null;
  nnNoContextSec: number | null;
  baselineSec: number;
  /** Typical travel time: historical segment averages + expected layover rests. */
  typicalSec: number;
  /** Driver layover info: resting now, and rests expected before reaching the stop. */
  layover: LayoverOutlook;
  delaySec: number;
  delayStatus: DelayStatus;
  /** NN(context) - NN(no context): how much contextual inputs moved this prediction. */
  contextEffectSec: number | null;
  trafficAhead: number;
  reportsMatched: number;
  remainingM: number;
  stopsAway: number;
  boarding: boolean;
  freshnessSec: number;
  lastFixT: number;
}

const MAX_BUS_SPEED = 14; // m/s; an ETA can never be faster than this.

function bucketFor(model: EtaModelFile, minutes: number) {
  return model.calibration.find((c) => minutes <= c.maxMin) ?? model.calibration[model.calibration.length - 1];
}

/** Model output in minutes of travel time (adds the typical time back for correction models). */
function modelMinutes(model: EtaModelFile, features: number[], typicalSec: number): number {
  const y = predictMinutes(model, features);
  return model.target === "residual-typical" ? typicalSec / 60 + y : y;
}

export function predictArrival(inp: FeatureInputs, opts: { useNeuralNet: boolean; gameDay?: GameDayRuntime }): EtaPrediction {
  const { obs, targetStop } = inp;
  const remainingM = remainingDistance(obs.s, targetStop);
  const baselineSec = baselineEtaSec(obs, targetStop);
  const typicalSec = typicalTravelSec(obs, targetStop, inp.now, inp.fleet);
  const layover = layoverOutlook(obs, targetStop, inp.now, inp.fleet);
  const boarding = obs.stationaryStop === targetStop && obs.stationarySec > 0;
  const physicalMin = Math.max(0, remainingM / MAX_BUS_SPEED - obs.freshnessSec);

  let method: PredictionMethod = "baseline-fallback";
  let fallbackReason: string | null = null;
  let nnContextSec: number | null = null;
  let nnNoContextSec: number | null = null;

  if (!opts.useNeuralNet) fallbackReason = "Neural network turned off in demo controls";
  else if (!CONTEXT_MODEL) fallbackReason = "Model weights unavailable";
  else {
    try {
      const m = modelMinutes(CONTEXT_MODEL, buildFeatures(inp, true), typicalSec);
      if (!Number.isFinite(m)) throw new Error("non-finite output");
      nnContextSec = Math.max(physicalMin, m * 60);
      method = "neural-net";
      if (NO_CONTEXT_MODEL) {
        const n = modelMinutes(NO_CONTEXT_MODEL, buildFeatures(inp, false), typicalSec);
        if (Number.isFinite(n)) nnNoContextSec = Math.max(physicalMin, n * 60);
      }
    } catch (e) {
      fallbackReason = `Model inference failed (${(e as Error).message})`;
    }
  }

  const etaSec = boarding ? 0 : method === "neural-net" ? nnContextSec! : Math.max(physicalMin, baselineSec);

  // Uncertainty band: calibrated residual quantiles from validation runs (NN), or a coarse heuristic (fallback).
  let lowSec: number;
  let highSec: number;
  if (method === "neural-net" && CONTEXT_MODEL) {
    const b = bucketFor(CONTEXT_MODEL, etaSec / 60);
    lowSec = etaSec + b.q10 * 60;
    highSec = etaSec + b.q90 * 60;
  } else {
    lowSec = etaSec * 0.75 - 30;
    highSec = etaSec * 1.35 + 60;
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
  if (method === "baseline-fallback") {
    score += 1;
    confidenceReasons.push("Using fallback formula");
  }
  const confidence: Confidence = boarding ? "high" : score >= 3 ? "low" : score >= 1 ? "medium" : "high";

  const delaySec = etaSec - typicalSec;
  const delayStatus: DelayStatus = delaySec > 240 ? "delayed" : delaySec > 90 ? "minor-delay" : "on-time";
  const reports = reportsAhead(obs, targetStop, inp.reports, inp.now);

  return applyGameDay({
    vehicleId: obs.vehicleId,
    stopIndex: targetStop,
    etaSec,
    lowSec,
    highSec,
    method,
    fallbackReason,
    confidence,
    confidenceReasons,
    nnContextSec,
    nnNoContextSec,
    baselineSec,
    typicalSec,
    layover,
    delaySec,
    delayStatus,
    contextEffectSec: nnContextSec !== null && nnNoContextSec !== null ? nnContextSec - nnNoContextSec : null,
    trafficAhead: trafficAhead(obs.s, targetStop, inp.ctx),
    reportsMatched: reports.matched.length,
    remainingM,
    stopsAway: route.stopsBetween(obs.s, targetStop).length + 1,
    boarding,
    freshnessSec: obs.freshnessSec,
    lastFixT: obs.lastFixT,
  }, inp, opts.gameDay, opts.useNeuralNet);
}
