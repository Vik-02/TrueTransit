import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import utsSnapshot from "@/data/lines-uts.json";
import { route as goldRoute } from "@/lib/route";
import { utsVehiclesUrl, type TransitLine } from "@/lib/lines";
import { geometryForLine, loopGeometry, type LineGeometry } from "@/ai/network/geometry";
import { NetworkTracker, zoneOf, type BusState, type NetSample, type NetStopEvent } from "@/ai/network/tracker";
import { emptyModel, fitNetworkModel, groupObs, predictLine, segmentObservations, type NetworkModel } from "@/ai/network/model";
import { SCHEDULE_PRIOR } from "@/ai/history/segment-table";
import type { LabeledSample } from "@/ai/history/samples";
import type { StopEvent } from "@/ai/history/stop-events";
import { TranslocPoller, type TelemetryFix } from "@/services/translocPoller";
import { getWeatherSnapshot } from "@/services/weather";
import { historyDir } from "../history/store";

/**
 * Background service for TrueTransit's all-lines ETA model (src/ai/network/): follows
 * every UTS bus from the live GPS feed, records real stop arrivals and labeled trips to
 * disk, and retrains the shared neural network every 10 minutes when new data has come in.
 *
 *   <dir>/network-events.ndjson   recorded arrivals/departures on every UTS line
 *   <dir>/network-samples.ndjson  recorded GPS situations with their real arrival times
 *   <dir>/network-model.json      history tables + neural network
 *
 * The Gold Line's own recorded trips (src/server/history/) are added to the training data.
 * Live ETAs are served by predict(); they work (from the schedule-based history table)
 * even before anything has been recorded. TRUETRANSIT_HISTORY=off turns recording off.
 */

const POLL_MS = 5_000;
const IDLE_POLL_MS = 30_000;
const REFIT_EVERY_MS = 10 * 60_000;
const GEO_EVERY_MS = 10 * 60_000;
const REFIT_MIN_NEW_SAMPLES = 20;
const REFIT_MIN_NEW_EVENTS = 60;
const EVENT_RETENTION_DAYS = 180;
const SAMPLE_RETENTION_DAYS = 45;
const MAX_EVENTS = 600_000;
const MAX_SAMPLES = 80_000;
const RECENT_MS = 35 * 60_000;
const GOLD_HISTORY = "gold-history";

const compact = (_k: string, v: unknown) => (typeof v === "number" && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v);

export interface NetworkModelStatus {
  recording: boolean;
  reason: string | null;
  use: NetworkModel["use"];
  version: number;
  fittedAt: number | null;
  stopEvents: number;
  samples: number;
  openSamples: number;
  metrics: NetworkModel["metrics"];
}

export interface LinePrediction {
  vehicleId: string;
  stop: number;
  stopId: string;
  at: number;
  method: "neural" | "history";
}

class NetworkEtaService {
  private model: NetworkModel = emptyModel();
  private readonly tracker = new NetworkTracker();
  private events: NetStopEvent[] = [];
  private samples: NetSample[] = [];
  private dir: string | null = null;
  private writes: Promise<void> = Promise.resolve();
  private geos = new Map<string, LineGeometry>();
  private geoByRoute = new Map<string, LineGeometry>();
  private precipitationMm = 0;
  private eventsAtFit = 0;
  private samplesAtFit = 0;
  private fitting: Promise<void> | null = null;
  private recentCache: { at: number; value: ReturnType<typeof groupObs> } | null = null;
  private started = false;
  private recording = false;
  private reason: string | null = "Not started";
  private poller: TranslocPoller | null = null;

  /** One all-routes vehicle poller per process (shared with the line views). */
  getPoller(): TranslocPoller {
    this.poller ??= new TranslocPoller({ url: utsVehiclesUrl() });
    return this.poller;
  }

  status(): NetworkModelStatus {
    return {
      recording: this.recording,
      reason: this.reason,
      use: this.model.use,
      version: this.model.version,
      fittedAt: this.model.fittedAt || null,
      stopEvents: this.events.length,
      samples: this.samples.length,
      openSamples: this.tracker.openSamples,
      metrics: this.model.metrics,
    };
  }

  async start() {
    if (this.started) return;
    this.started = true;
    this.geometryFromLines(utsSnapshot.lines as TransitLine[]);
    if (/^(off|false|0|no)$/i.test(process.env.TRUETRANSIT_HISTORY?.trim() ?? "")) {
      this.reason = "Turned off (TRUETRANSIT_HISTORY=off)";
      return;
    }
    if (/^(off|false|0|none|simulated)$/i.test(process.env.TRANSLOC_VEHICLES_URL?.trim() ?? "")) {
      this.reason = "Live bus feed is turned off, so there is nothing to record";
      return;
    }
    this.dir = historyDir();
    try {
      await mkdir(this.dir, { recursive: true });
      const now = Date.now();
      this.events = (await readLines(path.join(this.dir, "network-events.ndjson")))
        .filter(isEvent)
        .filter((e) => now - e.arriveMs < EVENT_RETENTION_DAYS * 86_400_000)
        .slice(-MAX_EVENTS);
      this.samples = (await readLines(path.join(this.dir, "network-samples.ndjson")))
        .filter(isSample)
        .filter((s) => now - s.tMs < SAMPLE_RETENTION_DAYS * 86_400_000)
        .slice(-MAX_SAMPLES);
      try {
        this.model = JSON.parse(await readFile(path.join(this.dir, "network-model.json"), "utf8")) as NetworkModel;
      } catch {
        /* first run */
      }
    } catch (e) {
      this.reason = `Can't open the history folder: ${(e as Error).message}`;
      return;
    }
    this.recording = true;
    this.reason = null;
    console.log(`[network] recording arrivals on every UTS line to ${this.dir} (${this.events.length} stop events, ${this.samples.length} samples on disk)`);
    await this.refreshGeometry();
    await this.refreshWeather();
    setInterval(() => void this.refreshGeometry(), GEO_EVERY_MS).unref?.();
    setInterval(() => void this.refreshWeather(), GEO_EVERY_MS).unref?.();
    setInterval(() => void this.maybeRefit(), REFIT_EVERY_MS).unref?.();
    void this.refit();
    this.schedulePoll(0);
  }

  private geometryFromLines(lines: TransitLine[]) {
    for (const l of lines) {
      if (l.agency !== "uts") continue;
      const prev = this.geos.get(l.id);
      if (prev && prev.stopIds.join() === l.stops.map((s) => s.id).join()) {
        this.geoByRoute.set(l.sourceRouteId, prev);
        continue;
      }
      const g = geometryForLine(l);
      if (!g) continue;
      this.geos.set(l.id, g);
      this.geoByRoute.set(l.sourceRouteId, g);
    }
  }

  private async refreshGeometry() {
    try {
      const { lineFeeds } = await import("@/services/lineFeeds");
      const cat = await lineFeeds().getCatalog();
      this.geometryFromLines(cat.lines);
    } catch {
      /* keep what we have */
    }
  }

  private async refreshWeather() {
    try {
      const w = await getWeatherSnapshot();
      this.precipitationMm = w.available ? w.precipitationMm : 0;
    } catch {
      this.precipitationMm = 0;
    }
  }

  private schedulePoll(ms: number) {
    setTimeout(() => void this.poll(), ms).unref?.();
  }

  private async poll() {
    let idle = false;
    try {
      const snap = await this.getPoller().pollOnce();
      if (snap.status === "live" && !snap.stale) {
        idle = snap.vehicles.length === 0;
        const now = Date.now();
        const byRoute = new Map<string, TelemetryFix[]>();
        for (const v of snap.vehicles) if (v.routeId) (byRoute.get(v.routeId) ?? byRoute.set(v.routeId, []).get(v.routeId)!).push(v);
        const events: NetStopEvent[] = [];
        const samples: NetSample[] = [];
        for (const [routeId, geo] of this.geoByRoute) {
          const r = this.tracker.ingest(geo, byRoute.get(routeId) ?? [], now, this.precipitationMm);
          events.push(...r.events);
          samples.push(...r.samples);
        }
        this.add(events, samples);
      }
    } catch (e) {
      console.error(`[network] poll failed: ${(e as Error).message}`);
    } finally {
      this.schedulePoll(idle ? IDLE_POLL_MS : POLL_MS);
    }
  }

  private add(events: NetStopEvent[], samples: NetSample[]) {
    if (events.length) {
      this.events.push(...events);
      if (this.events.length > MAX_EVENTS * 1.1) this.events = this.events.slice(-MAX_EVENTS);
      this.append("network-events.ndjson", events);
      this.recentCache = null;
    }
    if (samples.length) {
      this.samples.push(...samples);
      if (this.samples.length > MAX_SAMPLES * 1.1) this.samples = this.samples.slice(-MAX_SAMPLES);
      this.append("network-samples.ndjson", samples);
    }
  }

  private append(name: string, rows: unknown[]) {
    if (!this.dir) return;
    const file = path.join(this.dir, name);
    const text = rows.map((r) => JSON.stringify(r, compact)).join("\n") + "\n";
    this.writes = this.writes.then(() => appendFile(file, text)).catch((e) => console.error(`[network] write failed: ${(e as Error).message}`));
  }

  private async maybeRefit() {
    if (this.samples.length - this.samplesAtFit >= REFIT_MIN_NEW_SAMPLES || this.events.length - this.eventsAtFit >= REFIT_MIN_NEW_EVENTS) await this.refit();
  }

  /** The Gold Line's recorded trips, in the all-lines format (extra training data). */
  private async goldHistory(): Promise<{ geo: LineGeometry; events: NetStopEvent[]; samples: NetSample[] } | null> {
    try {
      const { getHistoryService } = await import("../history/service");
      const rec = getHistoryService().recorded();
      if (!rec) return null;
      const geo = loopGeometry(
        GOLD_HISTORY,
        goldRoute.length,
        goldRoute.stops.map((s) => s.distanceAlongM),
        goldRoute.stops.map((s) => String(s.index)),
        SCHEDULE_PRIOR.meanSec,
      );
      return { geo, events: rec.events.map((e: StopEvent) => ({ ...e, lineId: GOLD_HISTORY })), samples: rec.samples.map((s) => goldSample(geo, s)) };
    } catch {
      return null;
    }
  }

  refit(): Promise<void> {
    if (this.fitting) return this.fitting;
    if (!this.recording) return Promise.resolve();
    const started = Date.now();
    const events = [...this.events];
    const samples = [...this.samples];
    this.fitting = (async () => {
      const geos = new Map(this.geos);
      const gold = await this.goldHistory();
      if (gold) geos.set(GOLD_HISTORY, gold.geo);
      const model = await fitNetworkModel({
        events: gold ? [...gold.events, ...events] : events,
        samples: gold ? [...gold.samples, ...samples] : samples,
        geos,
        previous: this.model.network,
        nowMs: started,
        version: this.model.version + 1,
      });
      delete model.tables[GOLD_HISTORY];
      this.model = model;
      this.eventsAtFit = events.length;
      this.samplesAtFit = samples.length;
      console.log(`[network] model v${model.version} (${Date.now() - started} ms): ${model.metrics.note}`);
      if (this.dir) {
        const file = path.join(this.dir, "network-model.json");
        this.writes = this.writes
          .then(async () => {
            await writeFile(`${file}.tmp`, JSON.stringify(model, compact));
            await rename(`${file}.tmp`, file);
          })
          .catch((e) => console.error(`[network] write failed: ${(e as Error).message}`));
      }
    })()
      .catch((e) => console.error(`[network] refit failed: ${(e as Error).message}`))
      .finally(() => (this.fitting = null));
    return this.fitting;
  }

  private recent() {
    const now = Date.now();
    if (this.recentCache && now - this.recentCache.at < 15_000) return this.recentCache.value;
    let i = this.events.length;
    while (i > 0 && now - this.events[i - 1].arriveMs < RECENT_MS) i--;
    const value = groupObs(segmentObservations(this.events.slice(Math.max(0, i - 200)), this.geos));
    this.recentCache = { at: now, value };
    return value;
  }

  /**
   * TrueTransit ETAs for the buses of one UTS line: every stop, one lap ahead. Uses the
   * tracked state of each bus when the background service is following it, otherwise its
   * latest GPS report alone.
   */
  predict(line: TransitLine, fixes: TelemetryFix[], nowMs: number): LinePrediction[] {
    let geo = this.geos.get(line.id);
    if (!geo || geo.stopIds.join() !== line.stops.map((s) => s.id).join()) {
      this.geometryFromLines([line]);
      geo = this.geos.get(line.id);
    }
    if (!geo) return [];
    const g = geo;
    const ctx = { model: this.model, recent: this.recent(), precipitationMm: this.precipitationMm };
    const out: LinePrediction[] = [];
    for (const f of fixes) {
      let state: BusState | null = this.tracker.state(g, f.vehicleId, nowMs);
      if (!state || state.fixMs < f.timestamp - 15_000) {
        const p = g.project(f.lat, f.lon, state?.s);
        if (p.offsetM > 150) continue;
        const speed = typeof f.speedMps === "number" && Number.isFinite(f.speedMps) ? Math.max(0, f.speedMps) : 0;
        state = { lineId: g.lineId, vehicleId: f.vehicleId, s: p.s, fixMs: f.timestamp, fixSpeed: speed, avgSpeed60: speed, stationarySec: 0, inZone: zoneOf(g, p.s) };
      }
      for (const e of predictLine(g, state, nowMs, ctx)) {
        out.push({ vehicleId: f.vehicleId, stop: e.stop, stopId: g.stopIds[e.stop], at: nowMs + Math.round(e.sec * 1000), method: e.method });
      }
    }
    return out;
  }
}

function goldSample(geo: LineGeometry, s: LabeledSample): NetSample {
  return {
    lineId: GOLD_HISTORY,
    vehicleId: s.vehicleId,
    tMs: s.tMs,
    targetStop: s.targetStop,
    precipitationMm: s.precipitationMm,
    actualSec: s.actualSec,
    state: {
      lineId: GOLD_HISTORY,
      vehicleId: s.vehicleId,
      s: s.obs.s,
      fixMs: s.tMs - s.obs.freshnessSec * 1000,
      fixSpeed: s.obs.fixSpeed,
      avgSpeed60: s.obs.avgSpeed60,
      stationarySec: s.obs.stationarySec,
      inZone: zoneOf(geo, s.obs.s),
    },
  };
}

function isEvent(x: unknown): x is NetStopEvent {
  const e = x as NetStopEvent;
  return !!e && typeof e.lineId === "string" && typeof e.vehicleId === "string" && Number.isInteger(e.stop) && e.stop >= 0 && Number.isFinite(e.arriveMs) && e.departMs >= e.arriveMs;
}

function isSample(x: unknown): x is NetSample {
  const s = x as NetSample;
  return !!s && typeof s.lineId === "string" && Number.isFinite(s.tMs) && Number.isFinite(s.actualSec) && s.actualSec >= 0 && Number.isInteger(s.targetStop) && !!s.state && Number.isFinite(s.state.s);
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
      /* torn line */
    }
  }
  return out;
}

const KEY = Symbol.for("truetransit.networkEtaService");
type Holder = { [KEY]?: NetworkEtaService };

/** The process-wide all-lines ETA service (shared between instrumentation and route handlers). */
export function getNetworkEtaService(): NetworkEtaService {
  const g = globalThis as Holder;
  return (g[KEY] ??= new NetworkEtaService());
}
