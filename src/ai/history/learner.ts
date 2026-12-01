import { route } from "@/lib/route";
import { horizonBucketsMin } from "@/ai/eta/calibration";
import { buildFeatures, LEARNED_FEATURES } from "@/ai/eta/features";
import { predictArrival } from "@/ai/eta/predictor";
import { predictMinutes, type CalibrationBucket, type EtaModelFile } from "@/ai/eta/mlp";
import { DEFAULT_TRAIN_OPTIONS, trainMlpAsync, type TrainOptions } from "@/ai/eta/trainer";
import type { EtaModelBundle, LearningMetrics, ModelScore } from "@/ai/eta/active-model";
import { buildSegmentTable, type SegmentTable } from "./segment-table";
import { sampleInputs, type LabeledSample } from "./samples";
import type { StopEvent } from "./stop-events";

/**
 * Continuous learning from recorded Gold Line trips (run by the server every few minutes).
 *
 * 1. Split recorded samples by time: the most recent VAL_FRACTION are held out.
 * 2. Build the history table from stop events before the split, so held-out trips are
 *    never part of the history they are scored against.
 * 3. Score the published schedule, the history table and the speed–distance formula on
 *    the held-out trips.
 * 4. Train (or keep training, from the last weights) a small network that corrects the
 *    historical estimate, and score it on the same trips.
 * 5. Ship the learned correction only if it beats the historical estimate by MIN_GAIN.
 *    The error band shown in the app comes from the held-out errors of whatever is shipped.
 * 6. Rebuild the history table from every stop event for use from now on.
 */

export const MIN_TRAIN_SAMPLES = 300;
export const MIN_VAL_SAMPLES = 60;
const VAL_FRACTION = 0.2;
/** The learned correction must cut held-out error by this fraction to be shown. */
const MIN_GAIN = 0.02;
const MAX_TRAIN_SAMPLES = 30_000;
/** Start over from fresh weights at least this often (also when the feature set changes). */
const COLD_START_EVERY_MS = 24 * 3600_000;

export const LEARNER_TRAIN_OPTIONS: TrainOptions = { ...DEFAULT_TRAIN_OPTIONS, hidden: [32, 16], epochs: 40, patience: 6 };
const WARM_EPOCHS = 12;

export interface FitInput {
  events: StopEvent[];
  samples: LabeledSample[];
  /** Last trained correction network (shown or not): continued from when possible. */
  previous: EtaModelFile | null;
  nowMs: number;
  version: number;
  options?: TrainOptions;
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function score(errs: number[]): ModelScore | null {
  return errs.length ? { maeMin: errs.reduce((a, b) => a + Math.abs(b), 0) / errs.length / 60, n: errs.length } : null;
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[i];
}

/** 10/90% error quantiles of the shown estimate by predicted horizon (min). */
export function calibrate(pred: number[], actual: number[]): CalibrationBucket[] {
  const all = pred.map((p, i) => (actual[i] - p) / 60).sort((a, b) => a - b);
  let lo = 0;
  return horizonBucketsMin.map((maxMin) => {
    const resid = pred
      .map((p, i) => ({ m: p / 60, r: (actual[i] - p) / 60 }))
      .filter((x) => x.m > lo && x.m <= maxMin)
      .map((x) => x.r)
      .sort((a, b) => a - b);
    lo = maxMin;
    const use = resid.length >= 15 ? resid : all;
    return {
      maxMin,
      q10: +quantile(use, 0.1).toFixed(3),
      q90: +quantile(use, 0.9).toFixed(3),
      mae: +(use.reduce((a, b) => a + Math.abs(b), 0) / Math.max(1, use.length)).toFixed(3),
      n: resid.length,
    };
  });
}

function meanStd(X: number[][]): { mean: number[]; std: number[] } {
  const d = X[0].length;
  const mean = new Array<number>(d).fill(0);
  const std = new Array<number>(d).fill(0);
  for (const x of X) x.forEach((v, j) => (mean[j] += v / X.length));
  for (const x of X) x.forEach((v, j) => (std[j] += (v - mean[j]) ** 2 / X.length));
  return { mean, std: std.map((v) => Math.sqrt(v) || 1) };
}

/** Physically possible travel time (s) for a sample: the bus can't beat 14 m/s. */
function physicalMinSec(s: LabeledSample): number {
  const d = route.forwardDistance(s.obs.s, route.stops[s.targetStop].distanceAlongM);
  return Math.max(0, (d < 1 ? route.length : d) / 14 - s.obs.freshnessSec);
}

export interface FitResult {
  bundle: EtaModelBundle;
  /** The network trained this round, kept for warm starts even when it isn't shown. */
  candidate: EtaModelFile | null;
}

export async function fitModel(input: FitInput): Promise<FitResult> {
  const { events, nowMs, previous } = input;
  const opts = input.options ?? LEARNER_TRAIN_OPTIONS;
  const samples = [...input.samples].sort((a, b) => a.tMs - b.tMs).slice(-MAX_TRAIN_SAMPLES);
  const finalTable = buildSegmentTable(events, nowMs);

  const nVal = Math.floor(samples.length * VAL_FRACTION);
  if (nVal < MIN_VAL_SAMPLES) {
    const bundle: EtaModelBundle = {
      version: input.version,
      table: finalTable,
      residual: null,
      calibration: null,
      metrics: {
        fittedAt: nowMs,
        trainSamples: samples.length,
        valSamples: 0,
        scores: { schedule: null, historical: null, learned: null, baseline: null },
        shown: "historical",
        note: `Collecting: ${samples.length} recorded arrivals so far; scoring starts at ${Math.ceil(MIN_VAL_SAMPLES / VAL_FRACTION)}.`,
      },
    };
    return { bundle, candidate: previous };
  }

  const train = samples.slice(0, samples.length - nVal);
  const val = samples.slice(samples.length - nVal);
  const cutoffMs = val[0].tMs;
  const tableAtCutoff: SegmentTable = buildSegmentTable(
    events.filter((e) => e.departMs < cutoffMs),
    cutoffMs,
  );

  // Estimates on held-out trips (history as it stood before them).
  const valActual: number[] = [];
  const valTypical: number[] = [];
  const errSchedule: number[] = [];
  const errHist: number[] = [];
  const errBase: number[] = [];
  for (let i = 0; i < val.length; i++) {
    const s = val[i];
    const p = predictArrival(sampleInputs(s, tableAtCutoff), { useLearnedModel: false });
    valActual.push(s.actualSec);
    valTypical.push(p.typicalSec);
    errSchedule.push(Math.max(physicalMinSec(s), p.scheduleSec) - s.actualSec);
    errHist.push(p.etaSec - s.actualSec);
    errBase.push(p.baselineSec - s.actualSec);
    if (i % 200 === 199) await tick();
  }
  const histScore = score(errHist)!;

  let residual: EtaModelFile | null = null;
  let candidate: EtaModelFile | null = previous;
  let learnedPred: number[] | null = null;
  let note = "";
  if (train.length >= MIN_TRAIN_SAMPLES) {
    const featurize = async (rows: LabeledSample[]) => {
      const X: number[][] = [];
      const y: number[] = [];
      for (let i = 0; i < rows.length; i++) {
        const inp = sampleInputs(rows[i], tableAtCutoff);
        const typical = predictArrival(inp, { useLearnedModel: false }).typicalSec;
        X.push(buildFeatures(inp));
        y.push((rows[i].actualSec - typical) / 60);
        if (i % 200 === 199) await tick();
      }
      return { X, y };
    };
    const tr = await featurize(train);
    const va = await featurize(val);

    const prev = previous;
    const warm =
      !!prev &&
      prev.features.join() === LEARNED_FEATURES.join() &&
      nowMs - Date.parse(prev.training.trainedAt) < COLD_START_EVERY_MS &&
      prev.layers.length === opts.hidden.length + 1;
    const norm = warm ? { mean: prev!.featureMean, std: prev!.featureStd } : meanStd(tr.X);
    const normalize = (X: number[][]) => X.map((x) => x.map((v, j) => (v - norm.mean[j]) / (norm.std[j] || 1)));
    const result = await trainMlpAsync(
      normalize(tr.X),
      tr.y,
      normalize(va.X),
      va.y,
      warm ? { ...opts, epochs: WARM_EPOCHS } : opts,
      warm ? prev!.layers : undefined,
    );
    candidate = {
      name: "eta-learned",
      version: 3,
      target: "residual-typical",
      includeContext: true,
      features: [...LEARNED_FEATURES],
      featureMean: norm.mean.map((v) => +v.toFixed(6)),
      featureStd: norm.std.map((v) => +v.toFixed(6)),
      targetScale: 1,
      layers: result.layers,
      calibration: [],
      training: {
        dataset: "Recorded Gold Line arrivals (live TransLoc GPS)",
        trainSamples: train.length,
        valSamples: val.length,
        epochs: result.history.length,
        trainedAt: new Date(nowMs).toISOString(),
        warmStart: warm,
        seed: opts.seed,
      },
    };
    const trained = candidate;
    learnedPred = va.X.map((x, i) => Math.max(physicalMinSec(val[i]), valTypical[i] + predictMinutes(trained, x) * 60));
    const learnedScore = score(learnedPred.map((p, i) => p - valActual[i]))!;
    if (learnedScore.maeMin < histScore.maeMin * (1 - MIN_GAIN)) {
      residual = { ...candidate, calibration: [] };
      note = `Learned correction shown: ${learnedScore.maeMin.toFixed(2)} vs ${histScore.maeMin.toFixed(2)} min for history alone on the latest ${val.length} recorded arrivals.`;
    } else {
      note = `History alone shown: the learned correction (${learnedScore.maeMin.toFixed(2)} min) did not beat it (${histScore.maeMin.toFixed(2)} min) on the latest ${val.length} recorded arrivals.`;
    }
  } else {
    note = `History alone shown: the learned correction trains once ${MIN_TRAIN_SAMPLES} recorded arrivals are available (${train.length} so far).`;
  }

  const shownPred = residual && learnedPred ? learnedPred : valActual.map((a, i) => a + errHist[i]);
  if (residual) residual.calibration = calibrate(shownPred, valActual);
  const metrics: LearningMetrics = {
    fittedAt: nowMs,
    trainSamples: train.length,
    valSamples: val.length,
    scores: {
      schedule: score(errSchedule),
      historical: histScore,
      learned: learnedPred ? score(learnedPred.map((p, i) => p - valActual[i])) : null,
      baseline: score(errBase),
    },
    shown: residual ? "learned" : "historical",
    note,
  };
  return { bundle: { version: input.version, table: finalTable, residual, calibration: calibrate(shownPred, valActual), metrics }, candidate };
}
