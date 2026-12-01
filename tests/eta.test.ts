import { afterEach, describe, expect, it } from "vitest";
import { route } from "@/lib/route";
import type { ContextState } from "@/lib/context";
import { Rng } from "@/lib/sim/rng";
import { SimEngine } from "@/lib/sim/engine";
import { observe, type VehicleObservation } from "@/ai/eta/observation";
import { baselineEtaSec } from "@/ai/eta/baseline";
import { buildFeatures, CONTEXT_FEATURES, CORE_FEATURES, LEARNED_FEATURES } from "@/ai/eta/features";
import { batchGradients, initLayers, trainMlp, trainMlpAsync, DEFAULT_TRAIN_OPTIONS } from "@/ai/eta/trainer";
import { forward, type EtaModelFile } from "@/ai/eta/mlp";
import { predictArrival } from "@/ai/eta/predictor";
import { getActiveModel, resetActiveModel, setActiveModel } from "@/ai/eta/active-model";
import { SCHEDULE_PRIOR, scheduleOnlyTable } from "@/ai/history/segment-table";
import { makeReport } from "@/lib/reports";

const ctx = (over: Partial<{ boost: number; rain: number; event: boolean }> = {}): ContextState => ({
  traffic: { congestion: { emmet: 0.2, massie: 0.15, grounds: 0.1 }, source: "simulated", demoBoost: over.boost ?? 0 },
  weather: { precipitationMm: over.rain ?? 0, temperatureC: 15, condition: "", source: "simulated" },
  event: { active: over.event ?? false, name: "", venue: "", source: "simulated" },
});

const obsAt = (s: number, speed = 8): VehicleObservation => ({
  vehicleId: "GL-01",
  s,
  freshnessSec: 3,
  fixSpeed: speed,
  avgSpeed60: speed,
  stationarySec: 0,
  stationaryStop: null,
  lastFixT: 8 * 3600,
});

describe("route data", () => {
  it("has the 28 official stops in strictly increasing order along the ~10 km loop", () => {
    expect(route.stops).toHaveLength(28);
    expect(route.length).toBeGreaterThan(9500);
    expect(route.length).toBeLessThan(10500);
    for (let i = 1; i < route.stops.length; i++) {
      expect(route.stops[i].distanceAlongM).toBeGreaterThan(route.stops[i - 1].distanceAlongM);
    }
  });

  it("has the two driver break points", () => {
    expect(route.layoverStops.map((i) => route.stops[i].name)).toEqual([
      "Arlington Blvd @ Barracks Road Shopping Center",
      "Hereford Dr @ Runk Dining Hall",
    ]);
  });

  it("places every stop within 30 m of the route line", () => {
    for (const stop of route.stops) {
      const p = route.pointAt(stop.distanceAlongM);
      const dLat = (p.lat - stop.lat) * 111_000;
      const dLon = (p.lon - stop.lon) * 111_000 * Math.cos((stop.lat * Math.PI) / 180);
      expect(Math.hypot(dLat, dLon)).toBeLessThan(30);
    }
  });
});

describe("simulation", () => {
  it("rests at break points and usually leaves on a quarter-hour mark", () => {
    const e = new SimEngine({ seed: 9 }, ctx());
    for (let i = 0; i < 3 * 7200; i++) e.step(0.5, ctx());
    const deps = e.departures.filter((d) => route.isLayover(d.stopIndex));
    expect(deps.length).toBeGreaterThan(5);
    const onMark = deps.filter((d) => Math.abs(d.t / 900 - Math.round(d.t / 900)) * 900 < 1).length;
    expect(onMark / deps.length).toBeGreaterThan(0.3);
    for (const d of deps) {
      const arr = [...e.arrivals].reverse().find((a) => a.vehicleId === d.vehicleId && a.stopIndex === d.stopIndex && a.t < d.t);
      if (arr) expect(d.t - arr.t).toBeGreaterThanOrEqual(4 * 60 - 1);
    }
  });

  it("is deterministic for a given seed", () => {
    const run = () => {
      const e = new SimEngine({ seed: 42 }, ctx());
      for (let i = 0; i < 1200; i++) e.step(0.5, ctx());
      return e.vehicles.map((v) => v.s.toFixed(3)).join(",");
    };
    expect(run()).toBe(run());
  });

  it("moves buses forward along the route, never teleporting", () => {
    const e = new SimEngine({ seed: 7 }, ctx());
    for (let i = 0; i < 2000; i++) {
      const before = e.vehicles.map((v) => v.s);
      e.step(0.5, ctx());
      e.vehicles.forEach((v, k) => expect(route.forwardDistance(before[k], v.s)).toBeLessThan(10));
    }
  });
});

describe("neural network", () => {
  it("backprop gradients match finite differences", () => {
    const rng = new Rng(3);
    const layers = initLayers([4, 5, 3, 1], rng);
    const X = Array.from({ length: 6 }, () => Array.from({ length: 4 }, () => rng.normal()));
    const y = X.map((x) => x[0] - 2 * x[1] + 0.5);
    const { gW } = batchGradients(layers, X, y, 100); // large delta = pure MSE/2
    const loss = () => X.reduce((a, x, n) => a + 0.5 * (forward(layers, x)[0] - y[n]) ** 2, 0) / X.length;
    for (const [l, i] of [[0, 3], [1, 7], [2, 1]] as const) {
      const w = layers[l].W[i];
      layers[l].W[i] = w + 1e-5;
      const up = loss();
      layers[l].W[i] = w - 1e-5;
      const down = loss();
      layers[l].W[i] = w;
      expect(gW[l][i]).toBeCloseTo((up - down) / 2e-5, 4);
    }
  });

  it("learns a simple function", () => {
    const rng = new Rng(11);
    const X = Array.from({ length: 600 }, () => [rng.uniform(-1, 1), rng.uniform(-1, 1)]);
    const y = X.map(([a, b]) => 3 * a + b * b);
    const { layers } = trainMlp(X.slice(0, 500), y.slice(0, 500), X.slice(500), y.slice(500), { ...DEFAULT_TRAIN_OPTIONS, epochs: 60, patience: 60, hidden: [16], batchSize: 16 });
    const mae = X.slice(500).reduce((a, x, i) => a + Math.abs(forward(layers, x)[0] - y[500 + i]), 0) / 100;
    expect(mae).toBeLessThan(0.15);
  });

  it("trains asynchronously and can continue from existing weights", async () => {
    const rng = new Rng(5);
    const X = Array.from({ length: 300 }, () => [rng.uniform(-1, 1), rng.uniform(-1, 1)]);
    const y = X.map(([a, b]) => 2 * a - b);
    const opts = { ...DEFAULT_TRAIN_OPTIONS, epochs: 20, patience: 20, hidden: [8], batchSize: 16 };
    const first = await trainMlpAsync(X.slice(0, 250), y.slice(0, 250), X.slice(250), y.slice(250), opts);
    const mae = (L: typeof first.layers) => X.slice(250).reduce((s, x, i) => s + Math.abs(forward(L, x)[0] - y[250 + i]), 0) / 50;
    const warm = await trainMlpAsync(X.slice(0, 250), y.slice(0, 250), X.slice(250), y.slice(250), { ...opts, epochs: 5 }, first.layers);
    // A warm start never ends worse than where it started (best-on-validation is kept).
    expect(mae(warm.layers)).toBeLessThanOrEqual(mae(first.layers) + 1e-9);
  });
});

describe("ETA prediction", () => {
  const target = 15;
  const s = route.wrap(route.stops[target].distanceAlongM - 2500);
  const base = { obs: obsAt(s), targetStop: target, now: 8 * 3600 + 600, weekend: false, reports: [] };
  afterEach(() => resetActiveModel());

  /** A tiny "learned" model whose correction is a fixed number of minutes. */
  const constantModel = (minutes: number): EtaModelFile => ({
    name: "test",
    version: 3,
    target: "residual-typical",
    includeContext: true,
    features: [...LEARNED_FEATURES],
    featureMean: LEARNED_FEATURES.map(() => 0),
    featureStd: LEARNED_FEATURES.map(() => 1),
    targetScale: 1,
    layers: [{ inSize: LEARNED_FEATURES.length, outSize: 1, W: LEARNED_FEATURES.map(() => 0), b: [minutes], activation: "linear" }],
    calibration: [],
    training: { dataset: "test", trainSamples: 0, valSamples: 0, epochs: 0, trainedAt: new Date(0).toISOString(), warmStart: false, seed: 0 },
  });

  it("starts from the published GTFS schedule before any trips are recorded", () => {
    const p = predictArrival({ ...base, ctx: ctx() }, { useLearnedModel: true });
    expect(p.method).toBe("historical");
    expect(p.etaSec).toBeCloseTo(p.typicalSec, 5);
    expect(p.typicalSec).toBeCloseTo(p.scheduleSec, 5);
    expect(p.confidenceReasons.join(" ")).toMatch(/published schedule/);
    // Sum of the scheduled segments between here and the stop (no driver break on this stretch).
    expect(p.layover.ahead).toHaveLength(0);
    expect(p.typicalSec).toBeGreaterThan(60);
  });

  it("uses recorded segment times for the hour once they exist", () => {
    const table = scheduleOnlyTable();
    const slower = SCHEDULE_PRIOR.meanSec.map((x) => x * 1.5);
    table.byHour["8"] = { meanSec: slower, weight: slower.map(() => 10) };
    table.recorded.segments = 100;
    setActiveModel({ version: 1, table, residual: null, calibration: null, metrics: null });
    const p = predictArrival({ ...base, ctx: ctx() }, { useLearnedModel: true });
    expect(p.typicalSec).toBeCloseTo(p.scheduleSec * 1.5, 0);
    // Other hours keep the overall (here: schedule) times.
    const evening = predictArrival({ ...base, now: 17 * 3600, ctx: ctx() }, { useLearnedModel: true });
    expect(evening.typicalSec).toBeCloseTo(evening.scheduleSec, 5);
  });

  it("adds the learned correction only when a learned model is installed and enabled", () => {
    setActiveModel({ version: 2, table: scheduleOnlyTable(), residual: constantModel(1.5), calibration: null, metrics: null });
    const learned = predictArrival({ ...base, ctx: ctx() }, { useLearnedModel: true });
    expect(learned.method).toBe("learned");
    expect(learned.etaSec).toBeCloseTo(learned.typicalSec + 90, 5);
    expect(learned.learnedSec).toBeCloseTo(learned.etaSec, 5);
    const off = predictArrival({ ...base, ctx: ctx() }, { useLearnedModel: false });
    expect(off.method).toBe("historical");
    expect(off.learnedSec).toBeNull();
  });

  it("rejects a malformed model from the server and keeps the current one", () => {
    expect(setActiveModel({ version: 9, table: { overall: { meanSec: [1, 2] } } })).toBe(false);
    expect(getActiveModel().version).toBe(0);
    const bad = { ...constantModel(1), layers: [{ inSize: 3, outSize: 1, W: [0], b: [0], activation: "linear" }] };
    expect(setActiveModel({ version: 3, table: scheduleOnlyTable(), residual: bad, calibration: null, metrics: null })).toBe(true);
    expect(getActiveModel().residual).toBeNull();
  });

  it("passes traffic and precipitation into the learned model's inputs", () => {
    const precipitationIndex = CORE_FEATURES.length + CONTEXT_FEATURES.indexOf("precipitation");
    const trafficIndex = CORE_FEATURES.length + CONTEXT_FEATURES.indexOf("trafficAhead");
    const dry = buildFeatures({ ...base, ctx: ctx({ rain: 0 }) });
    const wet = buildFeatures({ ...base, ctx: ctx({ rain: 2 }) });
    expect(dry).toHaveLength(LEARNED_FEATURES.length);
    expect(dry[precipitationIndex]).toBe(0);
    expect(wet[precipitationIndex]).toBeCloseTo(Math.log1p(2), 10);
    const jam = buildFeatures({ ...base, ctx: ctx({ boost: 0.5 }) });
    expect(jam[trafficIndex]).toBeGreaterThan(dry[trafficIndex]);
  });

  it("falls back to the speed–distance formula only if history can't be computed", () => {
    const p = predictArrival({ ...base, ctx: ctx() }, { useLearnedModel: true });
    expect(p.baselineSec).toBeCloseTo(baselineEtaSec(base.obs, target), 5);
    expect(p.method).not.toBe("baseline-fallback");
  });

  it("notes rider reports on the trip without changing the ETA", () => {
    const report = makeReport({ category: "delayed", stopIndex: target, vehicleId: null, description: "", simT: base.now - 60, sessionId: "x" });
    const without = predictArrival({ ...base, ctx: ctx() }, { useLearnedModel: true });
    const withR = predictArrival({ ...base, ctx: ctx(), reports: [report] }, { useLearnedModel: true });
    expect(withR.reportsMatched).toBe(1);
    expect(withR.etaSec).toBe(without.etaSec);
  });

  it("gives an uncertainty range containing the estimate, from held-out errors when available", () => {
    const p = predictArrival({ ...base, ctx: ctx() }, { useLearnedModel: true });
    expect(p.lowSec).toBeLessThanOrEqual(p.etaSec);
    expect(p.highSec).toBeGreaterThan(p.etaSec);
    setActiveModel({ version: 1, table: scheduleOnlyTable(), residual: null, calibration: [{ maxMin: 999, q10: -1, q90: 2, mae: 1, n: 100 }], metrics: null });
    const c = predictArrival({ ...base, ctx: ctx() }, { useLearnedModel: true });
    expect(c.lowSec).toBeCloseTo(c.etaSec - 60, 5);
    expect(c.highSec).toBeCloseTo(c.etaSec + 120, 5);
  });
});

describe("GPS observations", () => {
  it("come from GPS fixes only", () => {
    const e = new SimEngine({ seed: 5 }, ctx());
    const v = e.vehicles[0];
    const o = observe(v.id, v.fixes, e.t)!;
    expect(o.s).toBe(v.fixes.at(-1)!.s);
  });
});
