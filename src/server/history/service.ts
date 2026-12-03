import { CORRIDORS, type Corridor } from "@/lib/route";
import { simulatedCongestion } from "@/lib/context";
import { serviceClock } from "@/lib/service-clock";
import { HistoryCollector, type CollectorContext } from "@/ai/history/collector";
import { fitModel } from "@/ai/history/learner";
import { scheduleOnlyTable } from "@/ai/history/segment-table";
import type { EtaModelBundle } from "@/ai/eta/active-model";
import type { EtaModelFile } from "@/ai/eta/mlp";
import { getWeatherSnapshot } from "@/services/weather";
import { getTrafficSnapshot } from "@/services/traffic";
import { getVehiclePoller } from "../vehicle-poller";
import { HistoryStore, historyDir } from "./store";
import type { StopEvent } from "@/ai/history/stop-events";
import type { LabeledSample } from "@/ai/history/samples";

/**
 * Background history service: runs for as long as the server does (started from
 * src/instrumentation.ts), whether or not anyone has the app open.
 *
 *  every 5 s     poll the Gold Line feed (60 s when no bus is reporting) and record stop
 *                arrivals/departures and labeled samples to disk
 *  every 10 min  refresh weather/traffic context; refit the model when new data arrived
 *
 * TRUETRANSIT_HISTORY=off turns it off; so does turning the live feed off.
 */

const POLL_MS = 5_000;
const IDLE_POLL_MS = 60_000;
const REFIT_EVERY_MS = 10 * 60_000;
const CONTEXT_EVERY_MS = 10 * 60_000;
/** New data needed before a scheduled refit is worth it. */
const REFIT_MIN_NEW_SAMPLES = 20;
const REFIT_MIN_NEW_EVENTS = 40;

export interface FitLogEntry {
  at: number;
  version: number;
  samples: number;
  stopEvents: number;
  shown: "learned" | "historical";
  historicalMae: number | null;
  learnedMae: number | null;
  durationMs: number;
}

export interface HistoryStatus {
  enabled: boolean;
  reason: string | null;
  dataDir: string | null;
  startedAt: number | null;
  lastPollAt: number | null;
  lastPollError: string | null;
  busesReporting: number;
  stopEvents: number;
  samples: number;
  openSamples: number;
  eventsLastHour: number;
  samplesLastHour: number;
  fitting: boolean;
  lastFitAt: number | null;
  lastFitError: string | null;
  fitLog: FitLogEntry[];
}

class HistoryService {
  private store: HistoryStore | null = null;
  private readonly collector = new HistoryCollector();
  private bundle: EtaModelBundle = { version: 0, table: scheduleOnlyTable(), residual: null, calibration: null, metrics: null };
  private candidate: EtaModelFile | null = null;
  private ctx: CollectorContext = { congestion: typicalCongestion(Date.now()), precipitationMm: 0 };
  private recent: { at: number; events: number; samples: number }[] = [];
  private eventsAtFit = 0;
  private samplesAtFit = 0;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private fitting: Promise<void> | null = null;
  status: HistoryStatus = {
    enabled: false,
    reason: "Not started",
    dataDir: null,
    startedAt: null,
    lastPollAt: null,
    lastPollError: null,
    busesReporting: 0,
    stopEvents: 0,
    samples: 0,
    openSamples: 0,
    eventsLastHour: 0,
    samplesLastHour: 0,
    fitting: false,
    lastFitAt: null,
    lastFitError: null,
    fitLog: [],
  };

  async start() {
    if (this.status.startedAt !== null) return;
    this.status.startedAt = Date.now();
    if (/^(off|false|0|no)$/i.test(process.env.TRUETRANSIT_HISTORY?.trim() ?? "")) {
      this.status.reason = "Turned off (TRUETRANSIT_HISTORY=off)";
      return;
    }
    if (!getVehiclePoller()) {
      this.status.reason = "Live bus feed is turned off, so there is nothing to record";
      return;
    }
    const store = new HistoryStore(historyDir());
    this.status.dataDir = store.dir;
    try {
      await store.load();
    } catch (e) {
      this.status.reason = `Can't open the history folder: ${(e as Error).message}`;
      return;
    }
    this.store = store;
    const saved = await store.loadModel();
    if (saved?.bundle) {
      this.bundle = saved.bundle;
      this.candidate = saved.candidate ?? null;
    }
    this.status.enabled = true;
    this.status.reason = null;
    this.refreshCounts();
    console.log(`[history] recording Gold Line arrivals to ${store.dir} (${store.events.length} stop events, ${store.samples.length} samples on disk)`);

    await this.refreshContext();
    setInterval(() => void this.refreshContext(), CONTEXT_EVERY_MS).unref?.();
    setInterval(() => void this.maybeRefit(), REFIT_EVERY_MS).unref?.();
    void this.refit(); // rebuild from what is on disk
    this.schedulePoll(0);
  }

  getBundle(): EtaModelBundle {
    return this.bundle;
  }

  /** Recorded Gold Line trips (also training data for the all-lines network), null when not recording. */
  recorded(): { events: StopEvent[]; samples: LabeledSample[] } | null {
    return this.store ? { events: this.store.events, samples: this.store.samples } : null;
  }

  private schedulePoll(ms: number) {
    this.pollTimer = setTimeout(() => void this.poll(), ms);
    this.pollTimer.unref?.();
  }

  private async poll() {
    const poller = getVehiclePoller();
    let idle = false;
    try {
      const snap = await poller!.pollOnce();
      const now = Date.now();
      this.status.lastPollAt = now;
      this.status.lastPollError = snap.error;
      if (snap.status === "live" && !snap.stale) {
        this.status.busesReporting = snap.vehicles.length;
        idle = snap.vehicles.length === 0;
        const { events, samples } = this.collector.ingest(snap.vehicles, now, this.ctx);
        this.store!.addEvents(events);
        this.store!.addSamples(samples);
        if (events.length || samples.length) this.recent.push({ at: now, events: events.length, samples: samples.length });
        this.refreshCounts();
      }
    } catch (e) {
      this.status.lastPollError = (e as Error).message;
    } finally {
      this.schedulePoll(idle ? IDLE_POLL_MS : POLL_MS);
    }
  }

  private refreshCounts() {
    const store = this.store!;
    const hourAgo = Date.now() - 3600_000;
    this.recent = this.recent.filter((r) => r.at > hourAgo);
    this.status.stopEvents = store.events.length;
    this.status.samples = store.samples.length;
    this.status.openSamples = this.collector.openSamples;
    this.status.eventsLastHour = this.recent.reduce((a, r) => a + r.events, 0);
    this.status.samplesLastHour = this.recent.reduce((a, r) => a + r.samples, 0);
  }

  private async refreshContext() {
    const now = Date.now();
    const congestion = typicalCongestion(now);
    try {
      const traffic = (await getTrafficSnapshot()) as { available?: boolean; congestion?: Record<Corridor, number> };
      if (traffic.available && traffic.congestion) Object.assign(congestion, traffic.congestion);
    } catch {
      /* typical pattern */
    }
    let precipitationMm = 0;
    try {
      const w = await getWeatherSnapshot();
      if (w.available) precipitationMm = w.precipitationMm;
    } catch {
      /* assume dry */
    }
    this.ctx = { congestion, precipitationMm };
  }

  private async maybeRefit() {
    const store = this.store;
    if (!store) return;
    const newSamples = store.samples.length - this.samplesAtFit;
    const newEvents = store.events.length - this.eventsAtFit;
    if (newSamples >= REFIT_MIN_NEW_SAMPLES || newEvents >= REFIT_MIN_NEW_EVENTS) await this.refit();
  }

  /** Refit from everything recorded so far (one at a time). */
  refit(): Promise<void> {
    if (this.fitting) return this.fitting;
    const store = this.store;
    if (!store) return Promise.resolve();
    this.status.fitting = true;
    const started = Date.now();
    const events = [...store.events];
    const samples = [...store.samples];
    this.fitting = fitModel({ events, samples, previous: this.candidate, nowMs: started, version: this.bundle.version + 1 })
      .then(async ({ bundle, candidate }) => {
        this.bundle = bundle;
        this.candidate = candidate;
        this.eventsAtFit = events.length;
        this.samplesAtFit = samples.length;
        this.status.lastFitAt = Date.now();
        this.status.lastFitError = null;
        const sc = bundle.metrics?.scores;
        this.status.fitLog = [
          {
            at: started,
            version: bundle.version,
            samples: samples.length,
            stopEvents: events.length,
            shown: bundle.metrics?.shown ?? "historical",
            historicalMae: sc?.historical?.maeMin ?? null,
            learnedMae: sc?.learned?.maeMin ?? null,
            durationMs: Date.now() - started,
          },
          ...this.status.fitLog,
        ].slice(0, 20);
        await store.saveModel({ bundle, candidate });
      })
      .catch((e) => {
        this.status.lastFitError = (e as Error).message;
        console.error(`[history] refit failed: ${(e as Error).message}`);
      })
      .finally(() => {
        this.fitting = null;
        this.status.fitting = false;
      });
    return this.fitting;
  }
}

function typicalCongestion(nowMs: number): Record<Corridor, number> {
  const clock = serviceClock(nowMs);
  const weekend = clock.dayOfWeek === 0 || clock.dayOfWeek === 6;
  return Object.fromEntries(CORRIDORS.map(({ id }) => [id, simulatedCongestion(id, clock.secondsOfDay / 3600, weekend)])) as Record<Corridor, number>;
}

const KEY = Symbol.for("truetransit.historyService");
type Holder = { [KEY]?: HistoryService };

/** The process-wide history service (shared between instrumentation and route handlers). */
export function getHistoryService(): HistoryService {
  const g = globalThis as Holder;
  return (g[KEY] ??= new HistoryService());
}
