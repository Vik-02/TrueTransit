import { serviceClock } from "@/lib/service-clock";
import { predictMinutes, type EtaModelFile } from "@/ai/eta/mlp";
import { DEFAULT_TRAIN_OPTIONS, trainMlpAsync, type TrainOptions } from "@/ai/eta/trainer";
import type { LineGeometry } from "./geometry";
import type { BusState, NetSample, NetStopEvent } from "./tracker";

/**
 * TrueTransit's ETA model for every UTS line (TransLoc's own arrival estimates are not used).
 *
 *  1. History table per line: stop-to-stop times start from the published schedule and
 *     move toward the recorded ones (recency-weighted, per hour of day), as for the Gold Line.
 *  2. Neural network, shared by all lines: a small MLP that corrects the history-table ETA
 *     from the live GPS state (speed, time stopped, how far ahead), time of day, rain and
 *     how fast the line has been running in the last 30 minutes. It is trained on every
 *     recorded arrival on every line (and the Gold Line's recorded trips), and only used
 *     once it beats the history table on the most recent held-out arrivals.
 */

export const HALF_LIFE_DAYS = 21;
const K_PRIOR = 3;
const K_HOUR = 5;
const MIN_FACTOR = 0.35;
const MAX_FACTOR = 3.5;
const MAX_SEGMENT_SEC = 20 * 60;
const PACE_WINDOW_MS = 30 * 60_000;

export const MIN_TRAIN_SAMPLES = 150;
export const MIN_VAL_SAMPLES = 40;
const VAL_FRACTION = 0.2;
const MAX_TRAIN_SAMPLES = 40_000;
/** The network is used when it is at least this much better than history alone on held-out trips. */
const MIN_GAIN = 0;
const COLD_START_EVERY_MS = 24 * 3600_000;
/** A line's ETAs use the network only after it has trained on this many of that line's own recorded trips. */
export const MIN_LINE_SAMPLES = 30;
/** ...and has been scored on at least this many of its own held-out trips. */
const MIN_LINE_VAL = 10;
/** Bounds on the network's correction, as a fraction of the history ETA (plus a fixed allowance). */
const MAX_CUT = 0.4;
const MAX_ADD = 0.6;
const ADD_ALLOWANCE_SEC = 60;
/** Recorded Gold Line trips (src/server/history/) count as trips on this line. */
export const GOLD_HISTORY_ALIASES: Record<string, string> = { "gold-history": "uts-67" };
const WARM_EPOCHS = 12;
export const NETWORK_TRAIN_OPTIONS: TrainOptions = { ...DEFAULT_TRAIN_OPTIONS, hidden: [32, 16], epochs: 40, patience: 6 };
/** No bus moves faster than this along a line (m/s): lower bound for any ETA. */
const MAX_MPS = 14;

export const NETWORK_FEATURES = [
  "history_eta_min",
  "schedule_eta_min",
  "distance_km",
  "stops_ahead",
  "lap_min",
  "fix_speed_mps",
  "avg_speed_60s_mps",
  "stopped_min",
  "fix_age_min",
  "hour_sin",
  "hour_cos",
  "weekend",
  "precip_mm",
  "recent_pace_ratio",
  "in_stop_zone",
] as const;

export interface LineTable {
  schedule: number[];
  overall: number[];
  /** Recency-weighted number of recorded trips behind each segment. */
  weight: number[];
  byHour: Record<string, number[]>;
  segments: number;
}

export interface NetworkModel {
  version: number;
  fittedAt: number;
  tables: Record<string, LineTable>;
  /** The trained network (kept for warm starts even when not used). */
  network: EtaModelFile | null;
  /** What live ETAs use: the network's correction, or the history table alone until it has proven better. */
  use: "neural" | "history";
  /** Lines the network has trained on enough of their own recorded trips to correct. */
  neuralLines?: string[];
  metrics: {
    trainSamples: number;
    valSamples: number;
    stopEvents: number;
    linesWithHistory: number;
    scheduleMaeMin: number | null;
    historyMaeMin: number | null;
    neuralMaeMin: number | null;
    note: string;
  };
}

export const emptyModel = (): NetworkModel => ({
  version: 0,
  fittedAt: 0,
  tables: {},
  network: null,
  use: "history",
  metrics: {
    trainSamples: 0,
    valSamples: 0,
    stopEvents: 0,
    linesWithHistory: 0,
    scheduleMaeMin: null,
    historyMaeMin: null,
    neuralMaeMin: null,
    note: "Collecting recorded arrivals; ETAs use the published schedule until real trips are recorded.",
  },
});

// ---------------------------------------------------------------------------------------
// History tables

interface SegObs {
  lineId: string;
  segment: number;
  hour: number;
  endMs: number;
  sec: number;
}

const hourOf = (ms: number) => Math.floor(serviceClock(ms).secondsOfDay / 3600);

/** Consecutive visits of one bus to stop i then i+1 on the same line. */
export function segmentObservations(events: NetStopEvent[], geos: Map<string, LineGeometry>): SegObs[] {
  const groups = new Map<string, NetStopEvent[]>();
  for (const e of events) {
    const k = `${e.lineId}|${e.vehicleId}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(e);
  }
  const out: SegObs[] = [];
  for (const list of groups.values()) {
    const geo = geos.get(list[0].lineId);
    if (!geo) continue;
    const n = geo.stopS.length;
    list.sort((a, b) => a.arriveMs - b.arriveMs);
    for (let k = 1; k < list.length; k++) {
      const a = list[k - 1];
      const b = list[k];
      if (a.stop >= n || b.stop !== (a.stop + 1) % n) continue;
      const sec = (b.arriveMs - a.arriveMs) / 1000;
      if (sec <= 0 || sec > MAX_SEGMENT_SEC) continue;
      out.push({ lineId: a.lineId, segment: a.stop, hour: hourOf(a.arriveMs), endMs: b.arriveMs, sec });
    }
  }
  return out;
}

export function buildTables(obs: SegObs[], geos: Map<string, LineGeometry>, nowMs: number): Record<string, LineTable> {
  const tables: Record<string, LineTable> = {};
  const byLine = new Map<string, SegObs[]>();
  for (const o of obs) (byLine.get(o.lineId) ?? byLine.set(o.lineId, []).get(o.lineId)!).push(o);
  for (const [lineId, geo] of geos) {
    const prior = geo.scheduleSec;
    const n = prior.length;
    const list = byLine.get(lineId) ?? [];
    const wOf = (ms: number) => Math.pow(0.5, Math.max(0, nowMs - ms) / (HALF_LIFE_DAYS * 86_400_000));
    const clip = (i: number, x: number) => Math.min(prior[i] * MAX_FACTOR, Math.max(prior[i] * MIN_FACTOR, x));
    const sum = new Array<number>(n).fill(0);
    const w = new Array<number>(n).fill(0);
    const hours = new Map<number, { sum: number[]; w: number[] }>();
    for (const o of list) {
      if (o.segment >= n) continue;
      const wt = wOf(o.endMs);
      const x = clip(o.segment, o.sec);
      sum[o.segment] += wt * x;
      w[o.segment] += wt;
      const h = hours.get(o.hour) ?? { sum: new Array<number>(n).fill(0), w: new Array<number>(n).fill(0) };
      h.sum[o.segment] += wt * x;
      h.w[o.segment] += wt;
      hours.set(o.hour, h);
    }
    const overall = prior.map((p, i) => (K_PRIOR * p + sum[i]) / (K_PRIOR + w[i]));
    const byHour: Record<string, number[]> = {};
    for (const [hour, h] of hours) byHour[hour] = overall.map((m, i) => +((K_HOUR * m + h.sum[i]) / (K_HOUR + h.w[i])).toFixed(2));
    tables[lineId] = { schedule: [...prior], overall: overall.map((x) => +x.toFixed(2)), weight: w.map((x) => +x.toFixed(2)), byHour, segments: list.length };
  }
  return tables;
}

const segTimesAt = (t: LineTable, ms: number) => t.byHour[hourOf(ms)] ?? t.overall;

/** Seconds from position `s` to stop `target` given per-segment times. */
export function travelSec(geo: LineGeometry, seg: number[], s: number, target: number): number {
  const n = geo.stopS.length;
  const i = geo.segmentAt(s);
  const len = geo.forward(geo.stopS[i], geo.stopS[(i + 1) % n]) || 1;
  const frac = Math.min(1, geo.forward(geo.stopS[i], s) / len);
  let sec = (1 - frac) * seg[i];
  for (let j = (i + 1) % n; j !== target; j = (j + 1) % n) sec += seg[j];
  return sec;
}

/** Recorded / scheduled time of the line's segments that finished in the last 30 min (1 = on schedule). */
function recentPace(obsByLine: Map<string, SegObs[]>, geo: LineGeometry, tMs: number): number {
  const list = obsByLine.get(geo.lineId);
  if (!list?.length) return 1;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (list[m].endMs < tMs - PACE_WINDOW_MS) lo = m + 1;
    else hi = m;
  }
  let rec = 0;
  let sch = 0;
  let k = 0;
  for (let i = lo; i < list.length && list[i].endMs <= tMs; i++, k++) {
    rec += list[i].sec;
    sch += geo.scheduleSec[list[i].segment] ?? 0;
  }
  return k >= 3 && sch > 0 ? Math.min(2, Math.max(0.5, rec / sch)) : 1;
}

export function groupObs(obs: SegObs[]): Map<string, SegObs[]> {
  const m = new Map<string, SegObs[]>();
  for (const o of obs) (m.get(o.lineId) ?? m.set(o.lineId, []).get(o.lineId)!).push(o);
  for (const l of m.values()) l.sort((a, b) => a.endMs - b.endMs);
  return m;
}

// ---------------------------------------------------------------------------------------
// Features and prediction

interface Situation {
  geo: LineGeometry;
  table: LineTable;
  state: BusState;
  target: number;
  tMs: number;
  precipitationMm: number;
  pace: number;
}

function physicalMinSec(x: Situation): number {
  const d = x.geo.forward(x.state.s, x.geo.stopS[x.target]) || x.geo.length;
  return Math.max(0, d / MAX_MPS - (x.tMs - x.state.fixMs) / 1000);
}

/** History-table ETA (s) for a situation, measured from `tMs`. */
export function historySec(x: Situation): number {
  const age = Math.max(0, (x.tMs - x.state.fixMs) / 1000);
  return Math.max(physicalMinSec(x), travelSec(x.geo, segTimesAt(x.table, x.tMs), x.state.s, x.target) - age);
}

function features(x: Situation, hist: number): number[] {
  const { geo, state, target, tMs } = x;
  const n = geo.stopS.length;
  const next = (geo.segmentAt(state.s) + 1) % n;
  const clock = serviceClock(tMs);
  const h = (clock.secondsOfDay / 86400) * 2 * Math.PI;
  const lap = x.table.schedule.reduce((a, b) => a + b, 0);
  return [
    hist / 60,
    travelSec(geo, x.table.schedule, state.s, target) / 60,
    (geo.forward(state.s, geo.stopS[target]) || geo.length) / 1000,
    (target - next + n) % n,
    lap / 60,
    state.fixSpeed,
    state.avgSpeed60,
    Math.min(15, state.stationarySec / 60),
    Math.max(0, (tMs - state.fixMs) / 60_000),
    Math.sin(h),
    Math.cos(h),
    clock.dayOfWeek === 0 || clock.dayOfWeek === 6 ? 1 : 0,
    Math.min(10, x.precipitationMm),
    x.pace,
    state.inZone === null ? 0 : 1,
  ];
}

export interface EtaContext {
  model: NetworkModel;
  /** Recent recorded segment times by line (for the pace feature). */
  recent: Map<string, SegObs[]>;
  precipitationMm: number;
}

/**
 * ETA (s from `tMs`) of a bus to every stop of its line, one lap ahead. A bus inside a
 * stop's zone is "at" that stop (0 s).
 */
export function predictLine(geo: LineGeometry, state: BusState, tMs: number, ctx: EtaContext): { stop: number; sec: number; method: "neural" | "history" }[] {
  const table = ctx.model.tables[geo.lineId] ?? buildTables([], new Map([[geo.lineId, geo]]), tMs)[geo.lineId];
  const pace = recentPace(ctx.recent, geo, tMs);
  const net = ctx.model.use === "neural" && ctx.model.neuralLines?.includes(geo.lineId) ? ctx.model.network : null;
  const out: { stop: number; sec: number; method: "neural" | "history" }[] = [];
  for (let target = 0; target < geo.stopS.length; target++) {
    if (target === state.inZone) {
      out.push({ stop: target, sec: 0, method: net ? "neural" : "history" });
      continue;
    }
    const x: Situation = { geo, table, state, target, tMs, precipitationMm: ctx.precipitationMm, pace };
    const hist = historySec(x);
    let sec = hist;
    if (net) {
      try {
        sec = Math.max(physicalMinSec(x), hist + boundCorrection(hist, predictMinutes(net, features(x, hist)) * 60));
      } catch {
        sec = hist;
      }
    }
    out.push({ stop: target, sec, method: net ? "neural" : "history" });
  }
  return out;
}

/** Keep the network's correction (s) within a plausible range of the history ETA. */
export function boundCorrection(hist: number, corr: number): number {
  return Math.min(hist * MAX_ADD + ADD_ALLOWANCE_SEC, Math.max(-hist * MAX_CUT, corr));
}

// ---------------------------------------------------------------------------------------
// Fitting

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const mae = (e: number[]) => (e.length ? e.reduce((a, b) => a + Math.abs(b), 0) / e.length / 60 : null);

function meanStd(X: number[][]) {
  const d = X[0].length;
  const mean = new Array<number>(d).fill(0);
  const std = new Array<number>(d).fill(0);
  for (const x of X) x.forEach((v, j) => (mean[j] += v / X.length));
  for (const x of X) x.forEach((v, j) => (std[j] += (v - mean[j]) ** 2 / X.length));
  return { mean, std: std.map((v) => Math.sqrt(v) || 1) };
}

export interface NetworkFitInput {
  events: NetStopEvent[];
  samples: NetSample[];
  geos: Map<string, LineGeometry>;
  previous: EtaModelFile | null;
  nowMs: number;
  version: number;
  options?: TrainOptions;
}

export async function fitNetworkModel(input: NetworkFitInput): Promise<NetworkModel> {
  const { events, geos, nowMs } = input;
  const opts = input.options ?? NETWORK_TRAIN_OPTIONS;
  const allObs = segmentObservations(events, geos);
  const finalTables = buildTables(allObs, geos, nowMs);
  const samples = input.samples
    .filter((s) => geos.has(s.lineId) && s.targetStop < geos.get(s.lineId)!.stopS.length)
    .sort((a, b) => a.tMs - b.tMs)
    .slice(-MAX_TRAIN_SAMPLES);
  const linesWithHistory = Object.values(finalTables).filter((t) => t.segments > 0).length;
  const base = { version: input.version, fittedAt: nowMs, tables: finalTables };

  const nVal = Math.floor(samples.length * VAL_FRACTION);
  if (nVal < MIN_VAL_SAMPLES) {
    return {
      ...base,
      network: input.previous,
      use: "history",
      metrics: {
        trainSamples: samples.length,
        valSamples: 0,
        stopEvents: events.length,
        linesWithHistory,
        scheduleMaeMin: null,
        historyMaeMin: null,
        neuralMaeMin: null,
        note: `Collecting: ${samples.length} recorded arrivals so far; the neural network trains at ${Math.ceil(MIN_VAL_SAMPLES / VAL_FRACTION)}.`,
      },
    };
  }

  const train = samples.slice(0, samples.length - nVal);
  const val = samples.slice(samples.length - nVal);
  const cutoff = val[0].tMs;
  // History as it stood before the held-out trips, so they are never scored against themselves.
  const obsBefore = allObs.filter((o) => o.endMs < cutoff);
  const tablesBefore = buildTables(obsBefore, geos, cutoff);
  const paceObs = groupObs(allObs);

  const featurize = async (rows: NetSample[]) => {
    const X: number[][] = [];
    const y: number[] = [];
    const hist: number[] = [];
    const sched: number[] = [];
    const floor: number[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const geo = geos.get(r.lineId)!;
      const x: Situation = { geo, table: tablesBefore[r.lineId], state: r.state, target: r.targetStop, tMs: r.tMs, precipitationMm: r.precipitationMm, pace: recentPace(paceObs, geo, r.tMs) };
      const h = historySec(x);
      X.push(features(x, h));
      y.push((r.actualSec - h) / 60);
      hist.push(h);
      floor.push(physicalMinSec(x));
      sched.push(Math.max(physicalMinSec(x), travelSec(geo, x.table.schedule, r.state.s, r.targetStop) - (r.tMs - r.state.fixMs) / 1000));
      if (i % 300 === 299) await tick();
    }
    return { X, y, hist, sched, floor };
  };
  const tr = await featurize(train);
  const va = await featurize(val);
  const actual = val.map((v) => v.actualSec);
  const historyMae = mae(va.hist.map((h, i) => h - actual[i]))!;
  const scheduleMae = mae(va.sched.map((h, i) => h - actual[i]));

  let network = input.previous;
  let neuralMae: number | null = null;
  let use: NetworkModel["use"] = "history";
  const neuralLines: string[] = [];
  let note: string;
  if (train.length >= MIN_TRAIN_SAMPLES) {
    const prev = input.previous;
    const warm =
      !!prev && prev.features.join() === NETWORK_FEATURES.join() && nowMs - Date.parse(prev.training.trainedAt) < COLD_START_EVERY_MS && prev.layers.length === opts.hidden.length + 1;
    const norm = warm ? { mean: prev!.featureMean, std: prev!.featureStd } : meanStd(tr.X);
    const normalize = (X: number[][]) => X.map((x) => x.map((v, j) => (v - norm.mean[j]) / (norm.std[j] || 1)));
    const result = await trainMlpAsync(normalize(tr.X), tr.y, normalize(va.X), va.y, warm ? { ...opts, epochs: WARM_EPOCHS } : opts, warm ? prev!.layers : undefined);
    network = {
      name: "eta-network-all-lines",
      version: 1,
      target: "residual-typical",
      includeContext: true,
      features: [...NETWORK_FEATURES],
      featureMean: norm.mean.map((v) => +v.toFixed(6)),
      featureStd: norm.std.map((v) => +v.toFixed(6)),
      targetScale: 1,
      layers: result.layers,
      calibration: [],
      training: {
        dataset: "Recorded arrivals on every UTS line (live GPS), incl. the Gold Line",
        trainSamples: train.length,
        valSamples: val.length,
        epochs: result.history.length,
        trainedAt: new Date(nowMs).toISOString(),
        warmStart: warm,
        seed: opts.seed,
      },
    };
    const net = network;
    const neuralPred = va.X.map((x, i) => Math.max(va.floor[i], va.hist[i] + boundCorrection(va.hist[i], predictMinutes(net, x) * 60)));
    neuralMae = mae(neuralPred.map((p, i) => p - actual[i]))!;
    // Per line: enough of its own trips to train on, and better than its history table on its own held-out trips.
    const lineOf = (r: NetSample) => GOLD_HISTORY_ALIASES[r.lineId] ?? r.lineId;
    const trainCount = new Map<string, number>();
    for (const r of train) trainCount.set(lineOf(r), (trainCount.get(lineOf(r)) ?? 0) + 1);
    const valErr = new Map<string, { h: number[]; n: number[] }>();
    val.forEach((r, i) => {
      const e = valErr.get(lineOf(r)) ?? valErr.set(lineOf(r), { h: [], n: [] }).get(lineOf(r))!;
      e.h.push(va.hist[i] - actual[i]);
      e.n.push(neuralPred[i] - actual[i]);
    });
    for (const [id, e] of valErr) {
      if ((trainCount.get(id) ?? 0) >= MIN_LINE_SAMPLES && e.n.length >= MIN_LINE_VAL && mae(e.n)! <= mae(e.h)! * (1 - MIN_GAIN)) neuralLines.push(id);
    }
    if (neuralLines.length) {
      use = "neural";
      note = `Neural network active on ${neuralLines.length} line${neuralLines.length === 1 ? "" : "s"}: ${neuralMae.toFixed(2)} min average error vs ${historyMae.toFixed(2)} min for the history table alone on the latest ${val.length} recorded arrivals.`;
    } else {
      note = `History table in use: the neural network (${neuralMae.toFixed(2)} min) has not yet beaten it (${historyMae.toFixed(2)} min) on any line's own recent recorded arrivals.`;
    }
  } else {
    note = `History table in use: the neural network trains once ${MIN_TRAIN_SAMPLES} recorded arrivals are available (${train.length} so far).`;
  }
  return {
    ...base,
    network,
    use,
    neuralLines,
    metrics: {
      trainSamples: train.length,
      valSamples: val.length,
      stopEvents: events.length,
      linesWithHistory,
      scheduleMaeMin: scheduleMae,
      historyMaeMin: historyMae,
      neuralMaeMin: neuralMae,
      note,
    },
  };
}
