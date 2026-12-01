import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { route } from "@/lib/route";
import type { StopEvent } from "@/ai/history/stop-events";
import { isLabeledSample, type LabeledSample } from "@/ai/history/samples";
import type { EtaModelFile } from "@/ai/eta/mlp";
import type { EtaModelBundle } from "@/ai/eta/active-model";

/**
 * On-disk history database: append-only newline-delimited JSON, one record per line.
 *
 *   <dir>/stop-events.ndjson   recorded arrivals/departures at each Gold Line stop
 *   <dir>/samples.ndjson       recorded GPS situations with their real arrival times
 *   <dir>/model.json           the current model (served at /api/eta-model) + last trained network
 *
 * The directory is TRUETRANSIT_DATA_DIR, default ./data/history (git-ignored).
 * Old records are dropped on load: stop events after EVENT_RETENTION_DAYS, samples beyond
 * the most recent MAX_SAMPLES or SAMPLE_RETENTION_DAYS.
 */

const EVENT_RETENTION_DAYS = 180;
const SAMPLE_RETENTION_DAYS = 45;
const MAX_SAMPLES = 60_000;
const MAX_EVENTS = 400_000;

export function historyDir(env: Record<string, string | undefined> = process.env): string {
  return path.resolve(env.TRUETRANSIT_DATA_DIR?.trim() || path.join(process.cwd(), "data", "history"));
}

/** Round floats so files stay small (positions to mm, times to ms already integers). */
const compact = (_k: string, v: unknown) => (typeof v === "number" && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v);

function isStopEvent(x: unknown): x is StopEvent {
  const e = x as StopEvent;
  return (
    !!e &&
    typeof e.vehicleId === "string" &&
    Number.isInteger(e.stop) &&
    e.stop >= 0 &&
    e.stop < route.stops.length &&
    Number.isFinite(e.arriveMs) &&
    Number.isFinite(e.departMs) &&
    e.departMs >= e.arriveMs
  );
}

export interface StoredModel {
  bundle: EtaModelBundle;
  candidate: EtaModelFile | null;
}

export class HistoryStore {
  events: StopEvent[] = [];
  samples: LabeledSample[] = [];
  private writes: Promise<void> = Promise.resolve();
  private ready = false;

  constructor(readonly dir: string) {}

  private file(name: string) {
    return path.join(this.dir, name);
  }

  async load(nowMs = Date.now()): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const eventsRaw = await readLines(this.file("stop-events.ndjson"));
    const samplesRaw = await readLines(this.file("samples.ndjson"));
    this.events = eventsRaw.filter(isStopEvent).filter((e) => nowMs - e.arriveMs < EVENT_RETENTION_DAYS * 86_400_000).slice(-MAX_EVENTS);
    this.samples = samplesRaw
      .filter(isLabeledSample)
      .filter((s) => nowMs - s.tMs < SAMPLE_RETENTION_DAYS * 86_400_000)
      .slice(-MAX_SAMPLES);
    // Rewrite files that carry a lot of dropped or invalid lines.
    if (eventsRaw.length > this.events.length * 1.25 + 100) await this.rewrite("stop-events.ndjson", this.events);
    if (samplesRaw.length > this.samples.length * 1.25 + 100) await this.rewrite("samples.ndjson", this.samples);
    this.ready = true;
  }

  get isReady() {
    return this.ready;
  }

  addEvents(events: StopEvent[]) {
    if (!events.length) return;
    this.events.push(...events);
    if (this.events.length > MAX_EVENTS * 1.1) this.events = this.events.slice(-MAX_EVENTS);
    this.append("stop-events.ndjson", events);
  }

  addSamples(samples: LabeledSample[]) {
    if (!samples.length) return;
    this.samples.push(...samples);
    if (this.samples.length > MAX_SAMPLES * 1.1) this.samples = this.samples.slice(-MAX_SAMPLES);
    this.append("samples.ndjson", samples);
  }

  async loadModel(): Promise<StoredModel | null> {
    try {
      return JSON.parse(await readFile(this.file("model.json"), "utf8")) as StoredModel;
    } catch {
      return null;
    }
  }

  saveModel(model: StoredModel): Promise<void> {
    return this.enqueue(async () => {
      const tmp = this.file("model.json.tmp");
      await writeFile(tmp, JSON.stringify(model, compact));
      await rename(tmp, this.file("model.json"));
    });
  }

  /** Resolves once every queued write has reached the disk. */
  flush(): Promise<void> {
    return this.writes;
  }

  private append(name: string, rows: unknown[]) {
    const text = rows.map((r) => JSON.stringify(r, compact)).join("\n") + "\n";
    void this.enqueue(() => appendFile(this.file(name), text));
  }

  private rewrite(name: string, rows: unknown[]) {
    return this.enqueue(async () => {
      const tmp = this.file(`${name}.tmp`);
      await writeFile(tmp, rows.map((r) => JSON.stringify(r, compact)).join("\n") + (rows.length ? "\n" : ""));
      await rename(tmp, this.file(name));
    });
  }

  /** Serialise writes so appends never interleave; a failed write is logged, not fatal. */
  private enqueue(job: () => Promise<void>): Promise<void> {
    this.writes = this.writes.then(job).catch((e) => console.error(`[history] write failed: ${(e as Error).message}`));
    return this.writes;
  }
}

async function readLines(file: string): Promise<unknown[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return [];
  }
  const out: unknown[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* torn last line after a crash: skip */
    }
  }
  return out;
}
