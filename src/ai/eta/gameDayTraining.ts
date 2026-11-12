/** Offline only: never imported by the browser. */
import path from "node:path";
import { route } from "@/lib/route";
import { resolveGame, type FootballGame } from "@/lib/gameDay";
import { defaultContext, serviceClock } from "@/ai/etaEngine";
import { predictArrival } from "./predictor";
import { fitGameDayProfile, estimateGameDay, ordinaryKey, type GameDayProfile } from "./gameDayBaseline";
import { splitHistory, type PreparedHistory, type HistorySample } from "./gameDayHistory";
import { GAME_DAY_FEATURES, buildGameDayFeatures, gameDayCorrectionSec, type GameDayBundle, type GameDayModel } from "./gameDayModel";
import { DEFAULT_TRAIN_OPTIONS, trainMlp } from "./trainer";

export function outputDirectory(name: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) throw new Error("Run name must contain only letters, numbers, hyphens and underscores");
  return path.resolve("artifacts/game-day", name);
}
export function sampleInputs(s: HistorySample) {
  const ms = Date.parse(s.observedAt), c = serviceClock(ms);
  return { obs: { vehicleId: s.vehicleId, s: route.stops[s.fromStop].distanceAlongM, fixSpeed: s.speedMps, avgSpeed60: s.speedMps, stationarySec: 0, stationaryStop: null, freshnessSec: 0, lastFixT: c.secondsOfDay }, targetStop: (s.fromStop + 1) % route.stops.length, now: c.secondsOfDay, weekend: c.dayOfWeek === 0 || c.dayOfWeek === 6, reports: [], ctx: defaultContext(c.secondsOfDay, c.dayOfWeek === 0 || c.dayOfWeek === 6) };
}
function reference(s: HistorySample, profile: GameDayProfile, games: FootballGame[]) {
  const inp = sampleInputs(s), nowMs = Date.parse(s.observedAt);
  const normal = profile.ordinary.find((r) => r.key === ordinaryKey(s.fromStop, nowMs) && r.days >= 3);
  if (!normal) return null;
  const active = resolveGame(games, nowMs);
  const estimate = estimateGameDay(profile, games, inp.obs.s, inp.targetStop, nowMs);
  if (active && estimate.status !== "ready") return null;
  const baselineSec = normal.meanSec + estimate.delaySec;
  return { baselineSec, ordinarySec: normal.meanSec, features: buildGameDayFeatures(inp.obs, inp.targetStop, nowMs, baselineSec, estimate.delaySec, active?.phase ?? null, active?.minutesToKickoff ?? 0) };
}
const average = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const quantile = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) * q)];

export function trainGameDayCandidate(history: PreparedHistory, games: FootballGame[], opts: { epochs?: number } = {}) {
  const split = splitHistory(history.samples);
  const profile = fitGameDayProfile({ ...history, samples: split.train });
  if (!profile.ordinary.some((r) => r.days >= 3)) throw new Error("Need at least three comparable ordinary training days per supported segment");
  const rows = (samples: HistorySample[]) => samples.flatMap((s) => { const r = reference(s, profile, games); return r ? [{ s, ...r }] : []; });
  const train = rows(split.train), validation = rows(split.validation);
  let model: GameDayModel | null = null;
  const warnings: string[] = [];
  // A useful game day model needs independently held-out event observations, too.
  if (train.some((r) => r.s.gameId) && validation.some((r) => r.s.gameId)) {
    const mean = GAME_DAY_FEATURES.map((_, i) => average(train.map((r) => r.features[i]))!);
    const std = mean.map((m, i) => Math.sqrt(average(train.map((r) => (r.features[i] - m) ** 2))!) || 1);
    const norm = (x: number[]) => x.map((v, i) => (v - mean[i]) / std[i]);
    const trained = trainMlp(train.map((r) => norm(r.features)), train.map((r) => (r.s.actualSec - r.baselineSec) / 60), validation.map((r) => norm(r.features)), validation.map((r) => (r.s.actualSec - r.baselineSec) / 60), { ...DEFAULT_TRAIN_OPTIONS, hidden: [16, 8], epochs: opts.epochs ?? 60 });
    model = { version: 1, features: [...GAME_DAY_FEATURES], mean, std, layers: trained.layers, maxDistanceM: Math.max(...train.map((r) => route.segments[r.s.fromStop].lengthM)), q10Sec: 0, q90Sec: 0 };
    const residuals = validation.map((r) => r.s.actualSec - r.baselineSec - gameDayCorrectionSec(model!, r.features));
    model.q10Sec = quantile(residuals, 0.1);
    model.q90Sec = quantile(residuals, 0.9);
    const baselineMae = average(validation.map((r) => Math.abs(r.s.actualSec - r.baselineSec)))!;
    const nnMae = average(residuals.map(Math.abs))!;
    if (nnMae >= baselineMae) { model = null; warnings.push("Correction NN did not improve validation MAE over the game day baseline; retained baseline only."); }
  } else warnings.push("Insufficient supported training/validation game history; no correction model fitted.");
  const bundle: GameDayBundle = { version: 1, profile, model };
  const scored = split.test.map((s) => {
    const inp = sampleInputs(s), ref = reference(s, profile, games);
    const old = predictArrival(inp, { useNeuralNet: true });
    const candidate = predictArrival(inp, { useNeuralNet: true, gameDay: { enabled: true, games, bundle, nowMs: Date.parse(s.observedAt) } });
    return { s, current: Math.abs(old.etaSec - s.actualSec) / 60, ordinary: ref ? Math.abs(ref.ordinarySec - s.actualSec) / 60 : null, baseline: ref ? Math.abs(ref.baselineSec - s.actualSec) / 60 : null, candidate: Math.abs(candidate.etaSec - s.actualSec) / 60, applied: !!candidate.gameDay?.applied, covered: s.actualSec >= candidate.lowSec && s.actualSec <= candidate.highSec };
  });
  const summary = (rs: typeof scored) => ({ samples: rs.length, supportedBaselineSamples: rs.filter((r) => r.baseline !== null).length, adjustedSamples: rs.filter((r) => r.applied).length, currentModelMaeMin: average(rs.map((r) => r.current)), ordinaryBaselineMaeMin: average(rs.flatMap((r) => r.ordinary === null ? [] : [r.ordinary])), gameDayBaselineMaeMin: average(rs.flatMap((r) => r.baseline === null ? [] : [r.baseline])), candidateMaeMin: average(rs.map((r) => r.candidate)), intervalCoverage: average(rs.map((r) => Number(r.covered))) });
  const report = {
    version: 1, provenance: history.provenance, source: history.source,
    protocol: "Chronological whole-game/day split; profile and normalisation from train only; early stopping, selection and calibration from validation only. Test untouched until final scoring.",
    limitations: "Adjacent-stop labels with measured layovers removed. Current-model comparator uses default simulated traffic/weather context because the export has no historical context. Multi-stop heuristic intervals are not calibrated by this evaluation.",
    groups: Object.fromEntries(Object.entries(split).map(([key, rows]) => [key, [...new Set(rows.map((r) => r.group))]])),
    rejected: history.rejected, warnings, modelSelected: model !== null,
    test: summary(scored),
    byPhase: Object.fromEntries(["ordinary", "pregame", "in-game", "postgame"].map((p) => [p, summary(scored.filter((r) => (r.s.phase ?? "ordinary") === p))])),
    byHorizon: Object.fromEntries([[0, 3], [3, 6], [6, 10], [10, Infinity]].map(([min, max]) => [`${min}-${max}`, summary(scored.filter((r) => r.s.actualSec / 60 > min && r.s.actualSec / 60 <= max))])),
    promotion: "Manual review required; no automatic replacement of the shipped model.",
  };
  return { bundle, report };
}
