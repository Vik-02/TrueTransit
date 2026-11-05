/**
 * Train and evaluate the TrueTransit ETA models on SYNTHETIC simulated trips.
 *
 *   npm run train            # full run (~220 simulated service windows)
 *   npm run train -- --quick # small smoke-test run
 *
 * Outputs:
 *   src/ai/eta/models/segment-history.json   typical segment travel times (from training runs)
 *   src/ai/eta/models/eta-context.json       MLP with contextual features
 *   src/ai/eta/models/eta-nocontext.json     MLP without contextual features (ablation)
 *   src/data/evaluation.json                  held-out test metrics shown on the Analytics page
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { Rng } from "../src/lib/sim/rng";
import { CORRIDORS, route } from "../src/lib/route";
import { effectiveCongestion } from "../src/lib/context";
import { drawScenario, simulateRun, segmentHistoryFrom, type RawSample } from "../src/ai/eta/dataset";
import { SEGMENT_HISTORY, typicalTravelSec, buildFeatures, CORE_FEATURES, CONTEXT_FEATURES } from "../src/ai/eta/features";
import { baselineEtaSec, BASELINE_PARAMS } from "../src/ai/eta/baseline";
import { trainMlp, DEFAULT_TRAIN_OPTIONS } from "../src/ai/eta/trainer";
import { forward, type CalibrationBucket, type EtaModelFile } from "../src/ai/eta/mlp";
import { horizonBucketsMin } from "../src/ai/eta/calibration";

const args = process.argv.slice(2);
const quick = args.includes("--quick");
const RUNS = quick ? 30 : Number(args[args.indexOf("--runs") + 1]) || 400;
const BASE_SEED = 1743;
const root = path.resolve(__dirname, "..");
const t0 = Date.now();
const log = (m: string) => console.log(m);

// ---------------------------------------------------------------- 1. simulate
log(`Simulating ${RUNS} synthetic service windows (4 shuttles each)...`);
const runs = Array.from({ length: RUNS }, (_, i) => {
  const sc = drawScenario(i, BASE_SEED);
  return { sc, ...simulateRun(sc) };
});
const totalSamples = runs.reduce((a, r) => a + r.samples.length, 0);
log(`  ${totalSamples} labelled samples in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// ---------------------------------------------------------------- 2. split BY RUN (no leakage)
const ids = new Rng(BASE_SEED).shuffle(runs.map((_, i) => i));
const nTest = Math.round(RUNS * 0.15);
const nVal = Math.round(RUNS * 0.15);
const testIds = new Set(ids.slice(0, nTest));
const valIds = new Set(ids.slice(nTest, nTest + nVal));
const split = (pred: (i: number) => boolean) => runs.filter((_, i) => pred(i));
const trainRuns = split((i) => !testIds.has(i) && !valIds.has(i));
const valRuns = split((i) => valIds.has(i));
const testRuns = split((i) => testIds.has(i));
log(`Split by simulation run: train ${trainRuns.length} / val ${valRuns.length} / test ${testRuns.length} runs`);

// ---------------------------------------------------------------- 3. historical segment times (train runs only)
SEGMENT_HISTORY.meanSec = segmentHistoryFrom(trainRuns);
SEGMENT_HISTORY.source = `Mean of ${trainRuns.length} synthetic training runs`;
writeFileSync(
  path.join(root, "src/ai/eta/models/segment-history.json"),
  JSON.stringify({ meanSec: SEGMENT_HISTORY.meanSec.map((x) => +x.toFixed(2)), source: SEGMENT_HISTORY.source }, null, 1),
);

// ---------------------------------------------------------------- 4. features
const flat = (rs: typeof runs) => rs.flatMap((r) => r.samples);
const trainS = flat(trainRuns);
const valS = flat(valRuns);
const testS = flat(testRuns);
const feats = (s: RawSample, ctx: boolean) =>
  buildFeatures({ obs: s.obs, targetStop: s.targetStop, ctx: s.ctx, now: s.now, weekend: s.weekend, reports: s.reports, fleet: s.fleet }, ctx);
const target = (s: RawSample) => s.actualSec / 60;
/** The network learns a CORRECTION to the schedule-aware typical time (minutes). */
const typicalMin = (s: RawSample) => typicalTravelSec(s.obs, s.targetStop, s.now, s.fleet) / 60;
const residual = (s: RawSample) => target(s) - typicalMin(s);

function stats(X: number[][]) {
  const d = X[0].length;
  const mean = new Array(d).fill(0);
  const std = new Array(d).fill(0);
  X.forEach((x) => x.forEach((v, i) => (mean[i] += v / X.length)));
  X.forEach((x) => x.forEach((v, i) => (std[i] += (v - mean[i]) ** 2 / X.length)));
  return { mean, std: std.map((s) => Math.sqrt(s) || 1) };
}

function trainVariant(includeContext: boolean) {
  const name = includeContext ? "eta-context" : "eta-nocontext";
  log(`\nTraining ${name} (${includeContext ? "core + context" : "core only"} features)`);
  const Xtr = trainS.map((s) => feats(s, includeContext));
  const { mean, std } = stats(Xtr);
  const norm = (X: number[][]) => X.map((x) => x.map((v, i) => (v - mean[i]) / std[i]));
  const XtrN = norm(Xtr);
  const XvalN = norm(valS.map((s) => feats(s, includeContext)));
  const XtestN = norm(testS.map((s) => feats(s, includeContext)));
  const opts = quick ? { ...DEFAULT_TRAIN_OPTIONS, epochs: 6 } : DEFAULT_TRAIN_OPTIONS;
  const { layers, bestEpoch } = trainMlp(XtrN, trainS.map(residual), XvalN, valS.map(residual), opts, log);

  // Calibrate uncertainty bands on validation runs (residual quantiles by predicted horizon).
  const valPred = XvalN.map((x, i) => Math.max(0, typicalMin(valS[i]) + forward(layers, x)[0]));
  const calibration: CalibrationBucket[] = horizonBucketsMin.map((maxMin, b) => {
    const minMin = b === 0 ? -Infinity : horizonBucketsMin[b - 1];
    const res = valS
      .map((s, i) => ({ p: valPred[i], r: target(s) - valPred[i] }))
      .filter((x) => x.p > minMin && x.p <= maxMin)
      .map((x) => x.r)
      .sort((a, b) => a - b);
    const q = (p: number) => (res.length ? res[Math.min(res.length - 1, Math.floor(p * res.length))] : 0);
    return {
      maxMin,
      q10: +q(0.1).toFixed(3),
      q90: +q(0.9).toFixed(3),
      mae: +(res.reduce((a, r) => a + Math.abs(r), 0) / Math.max(1, res.length)).toFixed(3),
      n: res.length,
    };
  });

  const model: EtaModelFile = {
    name,
    version: 2,
    target: "residual-typical",
    includeContext,
    features: [...CORE_FEATURES, ...(includeContext ? CONTEXT_FEATURES : [])],
    featureMean: mean.map((x) => +x.toFixed(6)),
    featureStd: std.map((x) => +x.toFixed(6)),
    targetScale: 1,
    layers: layers.map((L) => ({ ...L, W: L.W.map((w) => +w.toFixed(6)), b: L.b.map((w) => +w.toFixed(6)) })),
    calibration,
    training: {
      dataset: "Synthetic: TrueTransit Gold Line simulator (not real UVA shuttle history)",
      synthetic: true,
      trainRuns: trainRuns.length,
      valRuns: valRuns.length,
      testRuns: testRuns.length,
      trainSamples: trainS.length,
      epochs: bestEpoch,
      trainedAt: new Date().toISOString(),
      seed: BASE_SEED,
    },
  };
  writeFileSync(path.join(root, `src/ai/eta/models/${name}.json`), JSON.stringify(model));
  const testPred = XtestN.map((x, i) => Math.max(0, typicalMin(testS[i]) + forward(layers, x)[0]));
  return { model, testPred };
}

const ctxModel = trainVariant(true);
const noCtxModel = trainVariant(false);

// ---------------------------------------------------------------- 5. evaluate on held-out TEST runs
const actual = testS.map(target);
const basePred = testS.map((s) => baselineEtaSec(s.obs, s.targetStop) / 60);
const histPred = testS.map((s) => typicalTravelSec(s.obs, s.targetStop, s.now, s.fleet) / 60);
const mae = (pred: number[], idx: number[]) =>
  idx.length ? idx.reduce((a, i) => a + Math.abs(pred[i] - actual[i]), 0) / idx.length : null;
const all = testS.map((_, i) => i);
const pct = (base: number | null, model: number | null) =>
  base && model !== null ? +(((base - model) / base) * 100).toFixed(1) : null;

const summarize = (label: string, idx: number[]) => {
  const b = mae(basePred, idx);
  const n = mae(noCtxModel.testPred, idx);
  const c = mae(ctxModel.testPred, idx);
  const h = mae(histPred, idx);
  return {
    label,
    n: idx.length,
    baselineMae: b && +b.toFixed(3),
    historicalAvgMae: h && +h.toFixed(3),
    nnContextVsHistoricalPct: pct(h, c),
    nnNoContextMae: n && +n.toFixed(3),
    nnContextMae: c && +c.toFixed(3),
    nnContextVsBaselinePct: pct(b, c),
    nnNoContextVsBaselinePct: pct(b, n),
    contextVsNoContextPct: pct(n, c),
  };
};

const byHorizon = horizonBucketsMin.map((maxMin, b) => {
  const minMin = b === 0 ? 0 : horizonBucketsMin[b - 1];
  const idx = all.filter((i) => actual[i] >= minMin && actual[i] < maxMin);
  return summarize(maxMin === 999 ? `${minMin}+ min` : `${minMin}-${maxMin} min`, idx);
});

const traffic = (s: RawSample) => Math.max(...CORRIDORS.map((c) => effectiveCongestion(s.ctx, c.id)));
const conditions = [
  summarize("All test samples", all),
  summarize("Heavy traffic (any corridor > 0.5)", all.filter((i) => traffic(testS[i]) > 0.5)),
  summarize("Light traffic", all.filter((i) => traffic(testS[i]) <= 0.5)),
  summarize("Rain", all.filter((i) => testS[i].ctx.weather.precipitationMm > 0)),
  summarize("Arena event active", all.filter((i) => testS[i].ctx.event.active)),
  summarize(
    "Bus resting at a layover point",
    all.filter((i) => testS[i].obs.stationaryStop !== null && route.isLayover(testS[i].obs.stationaryStop!) && testS[i].obs.stationarySec > 0),
  ),
  summarize("Bus held abnormally (extended stop, simulated truth)", all.filter((i) => testS[i].truth.extendedHoldActive)),
  summarize("Rider reports present", all.filter((i) => testS[i].reports.length > 0)),
];

// Interval coverage of the calibrated 10-90% band on test data.
const cal = ctxModel.model.calibration;
let covered = 0;
ctxModel.testPred.forEach((p, i) => {
  const bucket = cal.find((c) => p <= c.maxMin) ?? cal[cal.length - 1];
  if (actual[i] >= p + bucket.q10 && actual[i] <= p + bucket.q90) covered++;
});

const evaluation = {
  generatedAt: new Date().toISOString(),
  kind: "model-evaluation-synthetic",
  disclaimer:
    "All numbers are measured on SYNTHETIC trips produced by the TrueTransit simulator. They show the model works on simulated dynamics; they are not real-world UVA results.",
  dataset: {
    runs: RUNS,
    trainRuns: trainRuns.length,
    valRuns: valRuns.length,
    testRuns: testRuns.length,
    trainSamples: trainS.length,
    valSamples: valS.length,
    testSamples: testS.length,
    splitBy: "simulation run (each run is an independent 75-minute service window; no run contributes to more than one split)",
    sampleEverySec: 30,
  },
  historicalAverage: {
    description: "Typical travel time from position to stop: mean segment times from the training runs plus expected layover rests from the quarter-hour departure rule (a schedule-like reference, no real-time speed)",
  },
  baseline: {
    description: "Remaining distance / recent average speed (typical speed if crawling) + fixed dwell per intermediate stop",
    params: BASELINE_PARAMS,
  },
  model: {
    architecture: `MLP ${[ctxModel.model.features.length, ...DEFAULT_TRAIN_OPTIONS.hidden, 1].join("-")} (ReLU), Huber loss, Adam`,
    contextFeatures: CONTEXT_FEATURES,
    coreFeatures: CORE_FEATURES,
    contextBestEpoch: ctxModel.model.training.epochs,
    noContextBestEpoch: noCtxModel.model.training.epochs,
  },
  overall: conditions[0],
  byHorizon,
  byCondition: conditions.slice(1),
  intervalCoverage10to90: +(covered / testS.length).toFixed(3),
  projectTarget: {
    description: "Hypothesis: >60% reduction in arrival-prediction error vs the existing tracking experience (with real data, contextual inputs and rider reports).",
    targetPct: 60,
  },
};
writeFileSync(path.join(root, "src/data/evaluation.json"), JSON.stringify(evaluation, null, 1));

log("\nHeld-out TEST results (synthetic, minutes MAE):");
console.table([conditions[0], ...byHorizon, ...conditions.slice(1)].map((r) => ({
  slice: r.label,
  n: r.n,
  baseline: r.baselineMae,
  "hist avg": r.historicalAvgMae,
  "NN no-ctx": r.nnNoContextMae,
  "NN ctx": r.nnContextMae,
  "ctx vs base %": r.nnContextVsBaselinePct,
  "ctx vs no-ctx %": r.contextVsNoContextPct,
})));
log(`10-90% band coverage on test: ${(evaluation.intervalCoverage10to90 * 100).toFixed(1)}%`);
log(`Done in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
