/**
 * Minimal feed-forward neural network (multi-layer perceptron) for ETA regression.
 * Inference lives here (used in the browser); training/backprop lives in trainer.ts.
 */

export interface DenseLayer {
  inSize: number;
  outSize: number;
  /** Row-major weights: W[o * inSize + i]. */
  W: number[];
  b: number[];
  activation: "relu" | "linear";
}

export interface CalibrationBucket {
  /** Upper bound of predicted ETA (min) for this bucket. */
  maxMin: number;
  /** Residual quantiles (actual - predicted), minutes, from held-out recorded trips. */
  q10: number;
  q90: number;
  mae: number;
  n: number;
}

export interface EtaModelFile {
  name: string;
  version: number;
  includeContext: boolean;
  features: string[];
  featureMean: number[];
  featureStd: number[];
  /** Model predicts minutes / targetScale. */
  targetScale: number;
  /**
   * What the output means. "minutes": travel time. "residual-typical": a correction in
   * minutes added to the schedule-aware typical travel time. Missing = "minutes".
   */
  target?: "minutes" | "residual-typical";
  layers: DenseLayer[];
  calibration: CalibrationBucket[];
  training: {
    /** What the model was trained on (always recorded real trips). */
    dataset: string;
    trainSamples: number;
    valSamples: number;
    epochs: number;
    trainedAt: string;
    /** Continued from the previous model's weights rather than trained from scratch. */
    warmStart: boolean;
    seed: number;
  };
}

export function forward(layers: DenseLayer[], x: number[]): number[] {
  let a = x;
  for (const L of layers) {
    const out = new Array<number>(L.outSize);
    for (let o = 0; o < L.outSize; o++) {
      let z = L.b[o];
      const row = o * L.inSize;
      for (let i = 0; i < L.inSize; i++) z += L.W[row + i] * a[i];
      out[o] = L.activation === "relu" ? (z > 0 ? z : 0) : z;
    }
    a = out;
  }
  return a;
}

export function normalize(x: number[], mean: number[], std: number[]): number[] {
  return x.map((v, i) => (v - mean[i]) / (std[i] || 1));
}

/** Predict travel time in minutes. Throws if the model file is malformed. */
export function predictMinutes(model: EtaModelFile, features: number[]): number {
  if (features.length !== model.features.length) {
    throw new Error(`Feature length ${features.length} != model input ${model.features.length}`);
  }
  const y = forward(model.layers, normalize(features, model.featureMean, model.featureStd))[0];
  return y * model.targetScale;
}

export function validateModel(m: unknown): m is EtaModelFile {
  const model = m as EtaModelFile;
  if (!model || !Array.isArray(model.layers) || model.layers.length === 0) return false;
  if (model.layers[0].inSize !== model.features?.length) return false;
  return model.layers.every((L) => L.W.length === L.inSize * L.outSize && L.b.length === L.outSize);
}
