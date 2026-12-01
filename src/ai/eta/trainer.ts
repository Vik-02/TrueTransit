import { Rng } from "@/lib/sim/rng";
import { forward, type DenseLayer } from "./mlp";

/**
 * Plain-TypeScript MLP training: He initialisation, mini-batch backprop,
 * Adam optimiser, Huber loss, early stopping on validation MAE.
 * Used by the server's continuous learner (src/server/history/learner.ts) and tests,
 * never shipped to the browser.
 */

export interface TrainOptions {
  hidden: number[];
  epochs: number;
  batchSize: number;
  learningRate: number;
  seed: number;
  huberDelta: number;
  patience: number;
  weightDecay: number;
}

export const DEFAULT_TRAIN_OPTIONS: TrainOptions = {
  hidden: [64, 32],
  epochs: 60,
  batchSize: 128,
  learningRate: 2e-3,
  seed: 7,
  huberDelta: 1.0,
  patience: 10,
  weightDecay: 1e-5,
};

export function initLayers(sizes: number[], rng: Rng): DenseLayer[] {
  const layers: DenseLayer[] = [];
  for (let l = 0; l < sizes.length - 1; l++) {
    const inSize = sizes[l];
    const outSize = sizes[l + 1];
    const std = Math.sqrt(2 / inSize);
    layers.push({
      inSize,
      outSize,
      W: Array.from({ length: inSize * outSize }, () => rng.normal(0, std)),
      b: new Array(outSize).fill(0),
      activation: l === sizes.length - 2 ? "linear" : "relu",
    });
  }
  return layers;
}

/** Gradient of the mean Huber loss over a batch, via backpropagation. Exported for gradient-check tests. */
export function batchGradients(layers: DenseLayer[], X: number[][], y: number[], delta: number) {
  const gW = layers.map((L) => new Float64Array(L.W.length));
  const gb = layers.map((L) => new Float64Array(L.b.length));
  let loss = 0;
  for (let n = 0; n < X.length; n++) {
    // Forward pass keeping activations.
    const acts: number[][] = [X[n]];
    const zs: number[][] = [];
    for (const L of layers) {
      const a = acts[acts.length - 1];
      const z = new Array<number>(L.outSize);
      const out = new Array<number>(L.outSize);
      for (let o = 0; o < L.outSize; o++) {
        let s = L.b[o];
        const row = o * L.inSize;
        for (let i = 0; i < L.inSize; i++) s += L.W[row + i] * a[i];
        z[o] = s;
        out[o] = L.activation === "relu" ? (s > 0 ? s : 0) : s;
      }
      zs.push(z);
      acts.push(out);
    }
    const err = acts[acts.length - 1][0] - y[n];
    const absErr = Math.abs(err);
    loss += absErr <= delta ? 0.5 * err * err : delta * (absErr - 0.5 * delta);
    let grad = [absErr <= delta ? err : delta * Math.sign(err)];
    // Backward pass.
    for (let l = layers.length - 1; l >= 0; l--) {
      const L = layers[l];
      const a = acts[l];
      const z = zs[l];
      const dz = grad.map((g, o) => (L.activation === "relu" ? (z[o] > 0 ? g : 0) : g));
      const prev = new Array<number>(L.inSize).fill(0);
      for (let o = 0; o < L.outSize; o++) {
        const d = dz[o];
        if (d === 0) continue;
        gb[l][o] += d;
        const row = o * L.inSize;
        for (let i = 0; i < L.inSize; i++) {
          gW[l][row + i] += d * a[i];
          prev[i] += d * L.W[row + i];
        }
      }
      grad = prev;
    }
  }
  const scale = 1 / X.length;
  gW.forEach((g) => g.forEach((_, i) => (g[i] *= scale)));
  gb.forEach((g) => g.forEach((_, i) => (g[i] *= scale)));
  return { gW, gb, loss: loss * scale };
}

export function meanAbsError(layers: DenseLayer[], X: number[][], y: number[]): number {
  let s = 0;
  for (let n = 0; n < X.length; n++) s += Math.abs(forward(layers, X[n])[0] - y[n]);
  return s / X.length;
}

export interface TrainResult {
  layers: DenseLayer[];
  bestEpoch: number;
  history: { epoch: number; trainLoss: number; valMae: number }[];
}

/**
 * Training loop as a generator that yields after every mini-batch, so callers can run it
 * to completion (trainMlp) or spread it over the event loop (trainMlpAsync).
 * `init` continues from existing weights (warm start) instead of a fresh initialisation.
 */
function* trainSteps(
  Xtr: number[][],
  ytr: number[],
  Xval: number[][],
  yval: number[],
  opts: TrainOptions,
  log: (msg: string) => void,
  init?: DenseLayer[],
): Generator<void, TrainResult> {
  const rng = new Rng(opts.seed);
  const layers = init ? structuredClone(init) : initLayers([Xtr[0].length, ...opts.hidden, 1], rng);
  const mW = layers.map((L) => new Float64Array(L.W.length));
  const vW = layers.map((L) => new Float64Array(L.W.length));
  const mb = layers.map((L) => new Float64Array(L.b.length));
  const vb = layers.map((L) => new Float64Array(L.b.length));
  const b1 = 0.9;
  const b2 = 0.999;
  const eps = 1e-8;
  let step = 0;
  const startMae = init ? meanAbsError(layers, Xval, yval) : Infinity;
  let best = { mae: startMae, epoch: -1, layers: structuredClone(layers) };
  const order = Array.from({ length: Xtr.length }, (_, i) => i);
  const history: TrainResult["history"] = [];

  for (let epoch = 0; epoch < opts.epochs; epoch++) {
    rng.shuffle(order);
    const lr = opts.learningRate * (epoch < 2 ? 0.5 : 1) * Math.pow(0.95, Math.max(0, epoch - 2));
    let lossSum = 0;
    let batches = 0;
    for (let start = 0; start < order.length; start += opts.batchSize) {
      const idx = order.slice(start, start + opts.batchSize);
      const { gW, gb, loss } = batchGradients(layers, idx.map((i) => Xtr[i]), idx.map((i) => ytr[i]), opts.huberDelta);
      lossSum += loss;
      batches++;
      step++;
      const c1 = 1 - Math.pow(b1, step);
      const c2 = 1 - Math.pow(b2, step);
      layers.forEach((L, l) => {
        for (let i = 0; i < L.W.length; i++) {
          const g = gW[l][i] + opts.weightDecay * L.W[i];
          mW[l][i] = b1 * mW[l][i] + (1 - b1) * g;
          vW[l][i] = b2 * vW[l][i] + (1 - b2) * g * g;
          L.W[i] -= (lr * (mW[l][i] / c1)) / (Math.sqrt(vW[l][i] / c2) + eps);
        }
        for (let i = 0; i < L.b.length; i++) {
          const g = gb[l][i];
          mb[l][i] = b1 * mb[l][i] + (1 - b1) * g;
          vb[l][i] = b2 * vb[l][i] + (1 - b2) * g * g;
          L.b[i] -= (lr * (mb[l][i] / c1)) / (Math.sqrt(vb[l][i] / c2) + eps);
        }
      });
      yield;
    }
    const valMae = meanAbsError(layers, Xval, yval);
    history.push({ epoch, trainLoss: lossSum / batches, valMae });
    log(`  epoch ${String(epoch + 1).padStart(2)}  train huber ${(lossSum / batches).toFixed(4)}  val MAE ${valMae.toFixed(4)}`);
    if (valMae < best.mae - 1e-5) best = { mae: valMae, epoch, layers: structuredClone(layers) };
    else if (epoch - best.epoch >= opts.patience) {
      log(`  early stop (best epoch ${best.epoch + 1})`);
      break;
    }
  }
  return { layers: best.layers, bestEpoch: best.epoch + 1, history };
}

export function trainMlp(
  Xtr: number[][],
  ytr: number[],
  Xval: number[][],
  yval: number[],
  opts: TrainOptions = DEFAULT_TRAIN_OPTIONS,
  log: (msg: string) => void = () => {},
  init?: DenseLayer[],
): TrainResult {
  const it = trainSteps(Xtr, ytr, Xval, yval, opts, log, init);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/** Same as trainMlp, but gives the event loop a turn every `yieldEveryBatches` batches. */
export async function trainMlpAsync(
  Xtr: number[][],
  ytr: number[],
  Xval: number[][],
  yval: number[],
  opts: TrainOptions = DEFAULT_TRAIN_OPTIONS,
  init?: DenseLayer[],
  yieldEveryBatches = 8,
): Promise<TrainResult> {
  const it = trainSteps(Xtr, ytr, Xval, yval, opts, () => {}, init);
  for (let n = 1; ; n++) {
    const r = it.next();
    if (r.done) return r.value;
    if (n % yieldEveryBatches === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}
