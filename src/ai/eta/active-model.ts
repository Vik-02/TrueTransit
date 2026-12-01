import { isSegmentTable, scheduleOnlyTable, type SegmentTable } from "@/ai/history/segment-table";
import { validateModel, type CalibrationBucket, type EtaModelFile } from "./mlp";

/**
 * The ETA model in use. The server learns it from recorded Gold Line trips
 * (src/server/history/) and serves it at /api/eta-model; the browser fetches it
 * every few minutes. Until anything has been recorded it is the published schedule.
 */

export interface ModelScore {
  /** Mean absolute error on held-out recorded trips (min). */
  maeMin: number;
  n: number;
}

export interface LearningMetrics {
  /** When this model was fitted (epoch ms). */
  fittedAt: number;
  trainSamples: number;
  valSamples: number;
  /** Validation scores of each estimate on the same held-out recorded trips (most recent ones). */
  scores: {
    schedule: ModelScore | null;
    historical: ModelScore | null;
    learned: ModelScore | null;
    baseline: ModelScore | null;
  };
  /** Which estimate the app shows: the learned correction only when it beats history. */
  shown: "learned" | "historical";
  note: string;
}

export interface EtaModelBundle {
  /** Bumped by the server on each refit. */
  version: number;
  table: SegmentTable;
  /** Learned correction on top of the historical estimate; null until it beats history on held-out trips. */
  residual: EtaModelFile | null;
  /** 10–90% error band of the shown estimate, from held-out recorded trips. */
  calibration: CalibrationBucket[] | null;
  metrics: LearningMetrics | null;
}

let active: EtaModelBundle = { version: 0, table: scheduleOnlyTable(), residual: null, calibration: null, metrics: null };

export function getActiveModel(): EtaModelBundle {
  return active;
}

/** Install a model (e.g. fetched from /api/eta-model). Invalid parts are dropped rather than trusted. */
export function setActiveModel(bundle: unknown): boolean {
  const b = bundle as EtaModelBundle;
  if (!b || !isSegmentTable(b.table)) return false;
  active = {
    version: Number(b.version) || 0,
    table: b.table,
    residual: b.residual && validateModel(b.residual) ? b.residual : null,
    calibration: Array.isArray(b.calibration) && b.calibration.length ? b.calibration : null,
    metrics: b.metrics ?? null,
  };
  return true;
}

/** Back to the published schedule (tests). */
export function resetActiveModel() {
  active = { version: 0, table: scheduleOnlyTable(), residual: null, calibration: null, metrics: null };
}
