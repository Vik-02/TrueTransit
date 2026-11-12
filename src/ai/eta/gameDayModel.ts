import { route } from "@/lib/route";
import type { FootballGame, GamePhase } from "@/lib/gameDay";
import { estimateGameDay, validateProfile, type GameDayEstimate, type GameDayProfile } from "./gameDayBaseline";
import { remainingDistance } from "./baseline";
import { layoverOutlook, type FeatureInputs } from "./features";
import { forward, type DenseLayer } from "./mlp";
import type { VehicleObservation } from "./observation";
import type { EtaPrediction } from "./predictor";

export const GAME_DAY_FEATURES = ["remainingKm", "speedMps", "hourSin", "hourCos", "adjustedBaselineMin", "gameDelayMin", "hoursToKickoff", "pregame", "inGame", "postgame"] as const;
export interface GameDayModel {
  version: 1;
  features: string[];
  mean: number[];
  std: number[];
  layers: DenseLayer[];
  maxDistanceM: number;
  q10Sec: number;
  q90Sec: number;
}
export interface GameDayBundle { version: 1; profile: GameDayProfile; model: GameDayModel | null }
export interface GameDayRuntime { enabled: boolean; games: FootballGame[]; bundle: GameDayBundle; nowMs: number }
export interface GameDayPrediction extends GameDayEstimate {
  applied: boolean;
  modelUsed: boolean;
  provenance: "recorded" | "fixture";
  trainingSource: string;
  adjustedBaselineSec: number;
}
const hourFormat = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
export function buildGameDayFeatures(obs: VehicleObservation, targetStop: number, nowMs: number, baselineSec: number, delaySec: number, phase: GamePhase | null, minutesToKickoff: number): number[] {
  const p = Object.fromEntries(hourFormat.formatToParts(new Date(nowMs)).map((v) => [v.type, v.value]));
  const angle = (Number(p.hour) + Number(p.minute) / 60) / 24 * 2 * Math.PI;
  return [remainingDistance(obs.s, targetStop) / 1000, obs.fixSpeed, Math.sin(angle), Math.cos(angle), baselineSec / 60, delaySec / 60, minutesToKickoff / 60, phase === "pregame" ? 1 : 0, phase === "in-game" ? 1 : 0, phase === "postgame" ? 1 : 0];
}
export function validateGameDayModel(value: unknown): value is GameDayModel {
  const m = value as GameDayModel;
  if (!m || m.version !== 1 || JSON.stringify(m.features) !== JSON.stringify(GAME_DAY_FEATURES)
    || !Array.isArray(m.mean) || m.mean.length !== GAME_DAY_FEATURES.length || !m.mean.every(Number.isFinite)
    || !Array.isArray(m.std) || m.std.length !== GAME_DAY_FEATURES.length || !m.std.every((v) => Number.isFinite(v) && v > 0)
    || !Number.isFinite(m.maxDistanceM) || m.maxDistanceM <= 0 || !Number.isFinite(m.q10Sec) || !Number.isFinite(m.q90Sec) || m.q10Sec > m.q90Sec
    || !Array.isArray(m.layers) || !m.layers.length) return false;
  return m.layers.every((l, i) => Number.isInteger(l.inSize) && Number.isInteger(l.outSize) && l.inSize === (i ? m.layers[i - 1].outSize : GAME_DAY_FEATURES.length) && l.outSize > 0
    && Array.isArray(l.W) && l.W.length === l.inSize * l.outSize && l.W.every(Number.isFinite) && Array.isArray(l.b) && l.b.length === l.outSize && l.b.every(Number.isFinite)
    && l.activation === (i === m.layers.length - 1 ? "linear" : "relu")) && m.layers.at(-1)!.outSize === 1;
}
export function validateBundle(value: unknown): value is GameDayBundle {
  const b = value as GameDayBundle;
  return !!b && b.version === 1 && validateProfile(b.profile) && (b.model === null || validateGameDayModel(b.model));
}
export const gameDayCorrectionSec = (m: GameDayModel, features: number[]) => forward(m.layers, features.map((v, i) => (v - m.mean[i]) / m.std[i]))[0] * 60;

/** Independent candidate path. The shipped network is never reused with a changed baseline. */
export function applyGameDay(p: EtaPrediction, inp: FeatureInputs, runtime: GameDayRuntime | undefined, useNeuralNet: boolean): EtaPrediction {
  if (!runtime?.enabled || p.boarding || !validateProfile(runtime.bundle.profile)) return p;
  const { profile, model } = runtime.bundle;
  if (!profile.trainedThrough || Date.parse(profile.trainedThrough) >= runtime.nowMs) return p;
  const estimate = estimateGameDay(profile, runtime.games, inp.obs.s, inp.targetStop, runtime.nowMs);
  if (estimate.status === "inactive") return p;
  const metadata = { ...estimate, applied: false, modelUsed: false, provenance: profile.provenance, trainingSource: profile.source, adjustedBaselineSec: 0 };
  if (estimate.status !== "ready") return { ...p, gameDay: metadata };
  const layover = layoverOutlook(inp.obs, inp.targetStop, inp.now, inp.fleet);
  const restSec = layover.currentWaitSec + layover.aheadWaitSec;
  const adjustedBaselineSec = estimate.ordinarySec + estimate.delaySec + restSec;
  // Historical labels are adjacent-stop traversals. Do not extrapolate the NN to full laps.
  const modelUsed = useNeuralNet && validateGameDayModel(model) && p.remainingM <= model.maxDistanceM && route.stopsBetween(inp.obs.s, inp.targetStop).length === 0;
  const correction = modelUsed ? gameDayCorrectionSec(model!, buildGameDayFeatures(inp.obs, inp.targetStop, runtime.nowMs, adjustedBaselineSec - restSec, estimate.delaySec, estimate.phase, resolveMinutes(runtime))) : 0;
  const physicalMin = Math.max(0, p.remainingM / 14 - inp.obs.freshnessSec);
  const etaSec = Math.max(physicalMin, layover.currentWaitSec, adjustedBaselineSec + correction);
  const typicalSec = estimate.ordinarySec + restSec;
  const delaySec = etaSec - typicalSec;
  const lowSec = Math.max(physicalMin, Math.min(etaSec, modelUsed ? etaSec + model!.q10Sec : etaSec * 0.65 - 30));
  const highSec = Math.max(etaSec + 30, modelUsed ? etaSec + model!.q90Sec : etaSec * 1.5 + 60);
  return { ...p, etaSec, typicalSec, layover, delaySec, delayStatus: delaySec > 240 ? "delayed" : delaySec > 90 ? "minor-delay" : "on-time",
    lowSec, highSec, confidence: "low", confidenceReasons: [modelUsed ? "Experimental model; evaluated on adjacent-stop historical trips" : "Historical game day estimate; range is a heuristic, not calibrated"],
    method: modelUsed ? "neural-net" : "game-day-history", nnContextSec: modelUsed ? etaSec : null, nnNoContextSec: null, contextEffectSec: null,
    fallbackReason: modelUsed ? null : "Using historical game day baseline; correction model unavailable or outside its supported horizon",
    gameDay: { ...metadata, applied: true, modelUsed, adjustedBaselineSec } };
}

function resolveMinutes(runtime: GameDayRuntime) {
  const game = runtime.games.find((g) => g.home && !g.cancelled && runtime.nowMs >= Date.parse(g.impactStartsAt) && runtime.nowMs < Date.parse(g.impactEndsAt));
  return game ? (Date.parse(game.kickoffAt) - runtime.nowMs) / 60000 : 0;
}
