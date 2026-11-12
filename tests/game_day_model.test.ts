import { describe, expect, it } from "vitest";
import { route } from "@/lib/route";
import { defaultContext } from "@/ai/etaEngine";
import { predictArrival } from "@/ai/eta/predictor";
import { fitGameDayProfile } from "@/ai/eta/gameDayBaseline";
import { GAME_DAY_FEATURES, buildGameDayFeatures, validateGameDayModel } from "@/ai/eta/gameDayModel";
import { trainGameDayCandidate, outputDirectory } from "@/ai/eta/gameDayTraining";
import { prepareHistory, splitHistory } from "@/ai/eta/gameDayHistory";
import { parseGames } from "@/lib/gameDay";
import { futureGame, historyFixture, games } from "./fixtures/game-day";

const history = historyFixture();
const profile = fitGameDayProfile(history);
const nowMs = Date.parse("2026-11-07T19:00:00Z");
const inp = {
  obs: { vehicleId: "test", s: 0, fixSpeed: 5, avgSpeed60: 5, stationarySec: 0, stationaryStop: null, freshnessSec: 0, lastFixT: 14 * 3600 },
  targetStop: 1, ctx: defaultContext(14 * 3600, true), now: 14 * 3600, weekend: true, reports: [],
};
const runtime = { enabled: true, games: parseGames([futureGame]), bundle: { version: 1 as const, profile, model: null }, nowMs };

describe("game day model integration", () => {
  it("preserves the shipped predictor unless the feature is explicitly enabled", () => {
    const old = predictArrival(inp, { useNeuralNet: true });
    expect(predictArrival(inp, { useNeuralNet: true, gameDay: { ...runtime, enabled: false } })).toEqual(old);
    expect(predictArrival(inp, { useNeuralNet: true, gameDay: { ...runtime, games: [] } }).etaSec).toBe(old.etaSec);
  });
  it("uses the learned baseline alone when no retrained correction model is available", () => {
    const p = predictArrival(inp, { useNeuralNet: true, gameDay: runtime });
    expect(p.etaSec).toBeCloseTo(140);
    expect(p.gameDay).toMatchObject({ applied: true, delaySec: 40, matchedGames: 2, provenance: "fixture" });
    expect(p.method).toBe("game-day-history");
    expect(p.nnContextSec).toBeNull(); // never add old residual weights to a new reference
    expect(p.confidence).toBe("low");
  });
  it("shares ordered features and rejects mismatched schemas and bad normalisation", () => {
    const values = buildGameDayFeatures(inp.obs, inp.targetStop, runtime.nowMs, 140, 40, "pregame", 60);
    expect(values).toHaveLength(GAME_DAY_FEATURES.length);
    expect(values.every(Number.isFinite)).toBe(true);
    expect(validateGameDayModel({ features: [...GAME_DAY_FEATURES].reverse() })).toBe(false);
    expect(validateGameDayModel(null)).toBe(false);
  });
  it("uses separately trained corrections and safely ignores incompatible models", () => {
    const model = { version: 1 as const, features: [...GAME_DAY_FEATURES], mean: GAME_DAY_FEATURES.map(() => 0), std: GAME_DAY_FEATURES.map(() => 1), layers: [{ inSize: GAME_DAY_FEATURES.length, outSize: 1, W: GAME_DAY_FEATURES.map(() => 0), b: [1], activation: "linear" as const }], maxDistanceM: 10000, q10Sec: -20, q90Sec: 20 };
    const predict = (m: typeof model) => predictArrival(inp, { useNeuralNet: true, gameDay: { ...runtime, bundle: { ...runtime.bundle, model: m } } });
    expect(validateGameDayModel(model)).toBe(true);
    expect(predict(model).etaSec).toBeCloseTo(200); // 140 baseline + 60 separately trained residual
    expect(predict(model).gameDay?.modelUsed).toBe(true);
    expect(predict({ ...model, features: [...model.features].reverse() }).etaSec).toBeCloseTo(140);
    expect(validateGameDayModel({ ...model, std: model.std.map(() => 0) })).toBe(false);
    expect(validateGameDayModel({ ...model, layers: [{ ...model.layers[0], W: [NaN] }] })).toBe(false);
  });
  it("does not apply historical profiles trained on later observations", () => {
    const p = predictArrival(inp, { useNeuralNet: true, gameDay: { ...runtime, bundle: { ...runtime.bundle, profile: { ...profile, trainedThrough: "2026-12-01T00:00:00Z" } } } });
    expect(p.gameDay?.applied).not.toBe(true);
    expect(p.etaSec).toBe(predictArrival(inp, { useNeuralNet: true }).etaSec);
  });
  it("does not change boarding or ordinary days", () => {
    const boarding = { ...inp, targetStop: 0, obs: { ...inp.obs, stationaryStop: 0, stationarySec: 10 } };
    expect(predictArrival(boarding, { useNeuralNet: true, gameDay: runtime }).etaSec).toBe(0);
    expect(predictArrival(inp, { useNeuralNet: true, gameDay: { ...runtime, nowMs: Date.parse("2026-11-09T19:00:00Z") } }).etaSec).toBe(predictArrival(inp, { useNeuralNet: true }).etaSec);
  });
});

describe("isolated historical training", () => {
  it("splits chronologically and never fits profiles on validation/test days", () => {
    const split = splitHistory(history.samples);
    expect(Math.max(...split.train.map((s) => Date.parse(s.arrivedAt)))).toBeLessThan(Math.min(...split.validation.map((s) => Date.parse(s.observedAt))));
    expect(Math.max(...split.validation.map((s) => Date.parse(s.arrivedAt)))).toBeLessThan(Math.min(...split.test.map((s) => Date.parse(s.observedAt))));
    const result = trainGameDayCandidate(history, parseGames(games), { epochs: 2 });
    expect(result.bundle.profile.trainedThrough).toBe(new Date(Math.max(...split.train.map((s) => Date.parse(s.arrivedAt)))).toISOString());
    expect(result.report.provenance).toBe("fixture");
    expect(result.report.test.samples).toBe(split.test.length);
    expect(result.report.test).toHaveProperty("currentModelMaeMin");
    expect(result.report.test).toHaveProperty("gameDayBaselineMaeMin");
    expect(result.report.test).toHaveProperty("paired.currentModelMaeMin");
    expect(result.report.test.paired.samples).toBe(result.report.test.supportedBaselineSamples);
    expect(result.report).toHaveProperty("byPhase");
    expect(result.report).toHaveProperty("byHorizon");
  });
  it("only permits fresh output folders under artifacts/game-day", () => {
    expect(outputDirectory("run-1")).toMatch(/artifacts\/game-day\/run-1$/);
    for (const name of ["../src/ai/eta/models", "", "/tmp/x", "a/b"]) expect(() => outputDirectory(name)).toThrow();
  });
  it("runs historical NN training with independent train, validation and test games", () => {
    const rows = [], schedule = [];
    for (let week = 0; week < 14; week++) {
      const start = Date.parse("2026-10-03T19:00:00Z") + week * 7 * 86400000;
      if (week >= 3) schedule.push({ ...futureGame, id: `week-${week}`, impactStartsAt: new Date(start - 7200000).toISOString(), kickoffAt: new Date(start + 3600000).toISOString(), endsAt: new Date(start + 14400000).toISOString(), impactEndsAt: new Date(start + 21600000).toISOString() });
      for (const sample of history.samples.slice(0, route.stops.length)) rows.push({ ...sample, observedAt: new Date(start).toISOString(), arrivedAt: new Date(start + (week >= 3 ? 200 : 100) * 1000).toISOString() });
    }
    const parsed = parseGames(schedule);
    const prepared = prepareHistory({ version: 1, provenance: "fixture", source: "Fixture training smoke test", segments: rows }, parsed);
    const result = trainGameDayCandidate(prepared, parsed, { epochs: 3 });
    expect(result.report.warnings.join()).not.toMatch(/Insufficient supported/);
    expect(result.report.test.adjustedSamples).toBeGreaterThan(0);
    expect(result.report.byPhase.pregame.samples).toBeGreaterThan(0);
    if (result.bundle.model) expect(validateGameDayModel(result.bundle.model)).toBe(true);
    expect(result.report.groups.train.every((g) => !result.report.groups.test.includes(g))).toBe(true);
  });
  it("refuses training when independent groups or ordinary coverage are missing", () => {
    expect(() => trainGameDayCandidate({ ...history, samples: history.samples.filter((r) => r.gameId) }, parseGames(games))).toThrow();
  });
});
