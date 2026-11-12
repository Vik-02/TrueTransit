import { describe, expect, it } from "vitest";
import { route } from "@/lib/route";
import type { ContextState } from "@/lib/context";
import { Rng } from "@/lib/sim/rng";
import { SimEngine } from "@/lib/sim/engine";
import { observe, type VehicleObservation } from "@/ai/eta/observation";
import { baselineEtaSec } from "@/ai/eta/baseline";
import { buildFeatures, CONTEXT_FEATURES, CORE_FEATURES } from "@/ai/eta/features";
import { batchGradients, initLayers, trainMlp, DEFAULT_TRAIN_OPTIONS } from "@/ai/eta/trainer";
import { forward } from "@/ai/eta/mlp";
import { CONTEXT_MODEL, NO_CONTEXT_MODEL, predictArrival } from "@/ai/eta/predictor";
import { drawScenario, simulateRun } from "@/ai/eta/dataset";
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

  it("ships trained weights with the expected feature sets", () => {
    expect(CONTEXT_MODEL).not.toBeNull();
    expect(NO_CONTEXT_MODEL).not.toBeNull();
    expect(CONTEXT_MODEL!.features).toEqual([...CORE_FEATURES, ...CONTEXT_FEATURES]);
    expect(NO_CONTEXT_MODEL!.features).toEqual([...CORE_FEATURES]);
    expect(CONTEXT_MODEL!.training.synthetic).toBe(true);
  });
});

describe("ETA prediction", () => {
  const target = 15;
  const s = route.wrap(route.stops[target].distanceAlongM - 2500);
  const base = { obs: obsAt(s), targetStop: target, now: 8 * 3600 + 600, weekend: false, reports: [] };

  it("displays the neural-network output, not the baseline", () => {
    const p = predictArrival({ ...base, ctx: ctx() }, { useNeuralNet: true });
    expect(p.method).toBe("neural-net");
    expect(p.etaSec).toBe(p.nnContextSec);
    expect(p.etaSec).not.toBeCloseTo(p.baselineSec, 0);
  });

  it("falls back to the baseline when the network is disabled", () => {
    const p = predictArrival({ ...base, ctx: ctx() }, { useNeuralNet: false });
    expect(p.method).toBe("baseline-fallback");
    expect(p.fallbackReason).toBeTruthy();
    expect(p.etaSec).toBeCloseTo(baselineEtaSec(base.obs, target), 5);
  });

  it("raises the ETA when traffic congestion increases", () => {
    const calm = predictArrival({ ...base, ctx: ctx() }, { useNeuralNet: true });
    const jam = predictArrival({ ...base, ctx: ctx({ boost: 0.55 }) }, { useNeuralNet: true });
    expect(jam.etaSec).toBeGreaterThan(calm.etaSec + 30);
    expect(jam.contextEffectSec!).toBeGreaterThan(calm.contextEffectSec!);
  });

  it("passes precipitation into contextual features and compares dry and wet predictions", () => {
    const dryContext = ctx({ rain: 0 });
    const wetContext = ctx({ rain: 2 });
    const dryFeatures = buildFeatures({ ...base, ctx: dryContext }, true);
    const wetFeatures = buildFeatures({ ...base, ctx: wetContext }, true);
    const precipitationIndex = CORE_FEATURES.length + CONTEXT_FEATURES.indexOf("precipitation");

    expect(dryFeatures[precipitationIndex]).toBe(0);
    expect(wetFeatures[precipitationIndex]).toBeCloseTo(Math.log1p(2), 10);

    const dryPrediction = predictArrival({ ...base, ctx: dryContext }, { useNeuralNet: true });
    const wetPrediction = predictArrival({ ...base, ctx: wetContext }, { useNeuralNet: true });

    expect(dryPrediction.method).toBe("neural-net");
    expect(wetPrediction.method).toBe("neural-net");
    expect(Number.isFinite(dryPrediction.etaSec)).toBe(true);
    expect(Number.isFinite(wetPrediction.etaSec)).toBe(true);
    expect(wetPrediction.etaSec).not.toBeCloseTo(dryPrediction.etaSec, 6);
  });

  it("raises the ETA when the bus has been held at a stop much longer than normal", () => {
    const at = route.stops[12].distanceAlongM;
    // Realistic inputs: a bus that just stopped still shows recent movement; a held bus does not.
    const dwell = (sec: number) =>
      predictArrival(
        { ...base, ctx: ctx(), obs: { ...obsAt(at, 0), avgSpeed60: sec < 60 ? 3.5 : 0, stationarySec: sec, stationaryStop: 12 } },
        { useNeuralNet: true },
      ).etaSec;
    expect(dwell(180)).toBeGreaterThan(dwell(20) + 60);
  });

  it("uses rider reports as a model input", () => {
    const report = makeReport({ category: "delayed", stopIndex: target, vehicleId: null, description: "", simT: base.now - 60, sessionId: "x" });
    const without = buildFeatures({ ...base, ctx: ctx() }, true);
    const withR = buildFeatures({ ...base, ctx: ctx(), reports: [report] }, true);
    expect(withR.at(-1)).toBeGreaterThan(without.at(-1)!);
    const p = predictArrival({ ...base, ctx: ctx(), reports: [report] }, { useNeuralNet: true });
    expect(p.reportsMatched).toBe(1);
  });

  it("gives an uncertainty range containing the estimate", () => {
    const p = predictArrival({ ...base, ctx: ctx() }, { useNeuralNet: true });
    expect(p.lowSec).toBeLessThanOrEqual(p.etaSec);
    expect(p.highSec).toBeGreaterThan(p.etaSec);
  });
});

describe("synthetic dataset", () => {
  it("is reproducible and labels every sample with a non-negative arrival time", () => {
    const a = simulateRun(drawScenario(3, 1743));
    const b = simulateRun(drawScenario(3, 1743));
    expect(a.samples.length).toBeGreaterThan(500);
    expect(a.samples.length).toBe(b.samples.length);
    expect(a.samples[100].actualSec).toBe(b.samples[100].actualSec);
    expect(a.samples.every((s) => s.actualSec >= 0)).toBe(true);
    expect(new Set(a.samples.map((s) => s.runId))).toEqual(new Set([3]));
  });

  it("observations come from GPS fixes only", () => {
    const e = new SimEngine({ seed: 5 }, ctx());
    const v = e.vehicles[0];
    const o = observe(v.id, v.fixes, e.t)!;
    expect(o.s).toBe(v.fixes.at(-1)!.s);
  });
});
