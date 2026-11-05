/**
 * Evaluate the SAVED model weights (no retraining):
 *   1. On fresh synthetic runs drawn with a different seed than training (never seen).
 *   2. On the app's demo scenarios (default, congestion, rain, event, extended stop),
 *      scoring predictions the same way the app does: every 30 s for every stop,
 *      checked when the bus actually arrives.
 *
 *   npm run evaluate
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { route } from "../src/lib/route";
import { simulatedCongestion, type ContextState } from "../src/lib/context";
import { DEFAULT_SIM_CONFIG, SimEngine } from "../src/lib/sim/engine";
import { drawScenario, simulateRun } from "../src/ai/eta/dataset";
import { observe } from "../src/ai/eta/observation";
import { predictArrival, CONTEXT_MODEL } from "../src/ai/eta/predictor";
import { typicalTravelSec } from "../src/ai/eta/features";

if (!CONTEXT_MODEL) {
  console.error("No trained model found. Run `npm run train` first.");
  process.exit(1);
}

type Row = { scenario: string; n: number; baseline: number; historical: number; nnNoContext: number; nnContext: number };
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const r3 = (x: number) => +x.toFixed(3);

// ------------------------------------------------------------------ 1. fresh held-out runs
const FRESH_SEED = 98_765;
const errs = { b: [] as number[], h: [] as number[], n: [] as number[], c: [] as number[] };
for (let i = 0; i < 25; i++) {
  const { samples } = simulateRun(drawScenario(i, FRESH_SEED));
  for (const s of samples) {
    const p = predictArrival(
      { obs: s.obs, targetStop: s.targetStop, ctx: s.ctx, now: s.now, weekend: s.weekend, reports: s.reports, fleet: s.fleet },
      { useNeuralNet: true },
    );
    if (p.boarding) continue; // bus is at the stop now; the app shows "Boarding", not an ETA
    errs.b.push(Math.abs(p.baselineSec - s.actualSec) / 60);
    errs.h.push(Math.abs(typicalTravelSec(s.obs, s.targetStop, s.now, s.fleet) - s.actualSec) / 60);
    errs.n.push(Math.abs((p.nnNoContextSec ?? p.baselineSec) - s.actualSec) / 60);
    errs.c.push(Math.abs(p.etaSec - s.actualSec) / 60);
  }
}
const rows: Row[] = [
  {
    scenario: "Fresh synthetic runs (unseen seed)",
    n: errs.c.length,
    baseline: r3(mean(errs.b)),
    historical: r3(mean(errs.h)),
    nnNoContext: r3(mean(errs.n)),
    nnContext: r3(mean(errs.c)),
  },
];

// ------------------------------------------------------------------ 2. app demo scenarios
function appContext(t: number, opts: { boost?: number; rain?: boolean; event?: boolean }): ContextState {
  const hour = (t / 3600) % 24;
  return {
    traffic: {
      congestion: {
        emmet: simulatedCongestion("emmet", hour, false),
        massie: simulatedCongestion("massie", hour, false),
        grounds: simulatedCongestion("grounds", hour, false),
      },
      source: "simulated",
      demoBoost: opts.boost ?? 0,
    },
    weather: opts.rain
      ? { precipitationMm: 4, temperatureC: 11, condition: "Moderate rain", source: "demo-control" }
      : { precipitationMm: 0, temperatureC: 16, condition: "Clear", source: "simulated" },
    event: { active: !!opts.event, name: "", venue: "", source: "simulated" },
  };
}

function demoScenario(name: string, opts: { boost?: number; rain?: boolean; event?: boolean; hold?: boolean }): Row {
  const engine = new SimEngine({ ...DEFAULT_SIM_CONFIG }, appContext(DEFAULT_SIM_CONFIG.startTime - DEFAULT_SIM_CONFIG.warmupSec, opts));
  const pending = new Map<string, { madeAt: number; lastFixT: number; b: number; h: number; n: number; c: number }[]>();
  const out = { b: [] as number[], h: [] as number[], n: [] as number[], c: [] as number[] };
  engine.onArrival = (e) => {
    const key = `${e.vehicleId}:${e.stopIndex}`;
    for (const p of pending.get(key) ?? []) {
      if (p.lastFixT >= e.t) continue;
      const actual = e.t - p.madeAt;
      out.b.push(Math.abs(p.b - actual) / 60);
      out.h.push(Math.abs(p.h - actual) / 60);
      out.n.push(Math.abs(p.n - actual) / 60);
      out.c.push(Math.abs(p.c - actual) / 60);
    }
    pending.delete(key);
  };
  if (opts.hold) engine.injectExtendedStop("GL-02", 7 * 60);
  let nextLog = engine.t;
  const end = engine.t + 2 * 3600;
  while (engine.t < end) {
    const ctx = appContext(engine.t, opts);
    engine.step(0.5, ctx);
    if (engine.t >= nextLog) {
      nextLog += 30;
      for (const v of engine.vehicles) {
        const obs = observe(v.id, v.fixes, engine.t);
        if (!obs) continue;
        for (const stop of route.stops) {
          const p = predictArrival({ obs, targetStop: stop.index, ctx, now: engine.t, weekend: false, reports: [] }, { useNeuralNet: true });
          if (p.boarding) continue;
          const key = `${v.id}:${stop.index}`;
          const list = pending.get(key) ?? [];
          list.push({ madeAt: engine.t, lastFixT: obs.lastFixT, b: p.baselineSec, h: p.typicalSec, n: p.nnNoContextSec ?? p.baselineSec, c: p.etaSec });
          pending.set(key, list);
        }
      }
    }
  }
  return { scenario: name, n: out.c.length, baseline: r3(mean(out.b)), historical: r3(mean(out.h)), nnNoContext: r3(mean(out.n)), nnContext: r3(mean(out.c)) };
}

rows.push(
  demoScenario("Demo: default (Tue 8:05 AM, clear)", {}),
  demoScenario("Demo: + traffic congestion", { boost: 0.55 }),
  demoScenario("Demo: + rain", { rain: true }),
  demoScenario("Demo: + JPJ event", { event: true }),
  demoScenario("Demo: + extended stop (7 min hold)", { hold: true }),
  demoScenario("Demo: congestion + rain + hold", { boost: 0.55, rain: true, hold: true }),
);

console.log("MAE in minutes (synthetic / simulated data only):");
console.table(rows.map((r) => ({ ...r, "NN ctx vs baseline": `${(((r.baseline - r.nnContext) / r.baseline) * 100).toFixed(1)}%` })));
writeFileSync(path.resolve(__dirname, "../src/data/demo-scenarios.json"), JSON.stringify({ generatedAt: new Date().toISOString(), rows }, null, 1));
console.log("Wrote src/data/demo-scenarios.json");
