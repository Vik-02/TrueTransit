import { describe, expect, it } from "vitest";
import utsSnapshot from "@/data/lines-uts.json";
import type { TransitLine } from "@/lib/lines";
import { geometryForLine, type LineGeometry } from "@/ai/network/geometry";
import { NetworkTracker, type NetSample, type NetStopEvent } from "@/ai/network/tracker";
import { emptyModel, fitNetworkModel, predictLine, travelSec } from "@/ai/network/model";
import type { TelemetryFix } from "@/services/translocPoller";

const lines = utsSnapshot.lines as TransitLine[];
const green = lines.find((l) => l.id === "uts-68")!;
const geo = geometryForLine(green)!;

/** Point at distance `s` along the line's path (inverse of projection, for synthetic buses). */
function pointAt(line: TransitLine, g: LineGeometry, s: number): [number, number] {
  const path = line.paths[0];
  const best = { d: Infinity, p: path[0] };
  // Brute force: sample the path finely and take the point projecting closest to s.
  for (let i = 1; i < path.length; i++) {
    for (let k = 0; k <= 20; k++) {
      const p: [number, number] = [path[i - 1][0] + ((path[i][0] - path[i - 1][0]) * k) / 20, path[i - 1][1] + ((path[i][1] - path[i - 1][1]) * k) / 20];
      const ps = g.project(p[0], p[1]).s;
      const d = Math.min(g.forward(ps, s), g.forward(s, ps));
      if (d < best.d) {
        best.d = d;
        best.p = p;
      }
    }
  }
  return best.p as [number, number];
}

describe("line geometry", () => {
  it("places every UTS line's stops in loop order", () => {
    for (const line of lines) {
      const g = geometryForLine(line);
      expect(g, line.id).not.toBeNull();
      const n = g!.stopS.length;
      // Going once around the loop from stop 0 visits the stops in order.
      const total = g!.stopS.reduce((a, s, i) => a + g!.forward(s, g!.stopS[(i + 1) % n]), 0);
      expect(total / g!.length, line.id).toBeLessThan(1.05);
    }
  });

  it("history ETAs grow stop by stop and equal the schedule with no recorded trips", () => {
    const n = geo.stopS.length;
    const etas = Array.from({ length: n - 1 }, (_, k) => travelSec(geo, geo.scheduleSec, geo.stopS[0], k + 1));
    for (let k = 1; k < etas.length; k++) expect(etas[k]).toBeGreaterThan(etas[k - 1]);
    expect(etas[0]).toBeCloseTo(geo.scheduleSec[0], 5);
  });
});

describe("network tracker + model", () => {
  /** A bus driving the loop at a pace `factor` × the schedule, one fix every 5 s. */
  function drive(factor: number, laps: number, t0: number) {
    const tracker = new NetworkTracker();
    const events: NetStopEvent[] = [];
    const samples: NetSample[] = [];
    const n = geo.stopS.length;
    const lap = geo.scheduleSec.reduce((a, b) => a + b, 0) * factor;
    const pts = new Map<number, [number, number]>();
    for (let t = 0; t < lap * laps; t += 5) {
      // Position: linear in time within each scheduled segment.
      let rem = (t % lap) / factor;
      let i = 0;
      while (rem > geo.scheduleSec[i]) rem -= geo.scheduleSec[i++ % n];
      const segLen = geo.forward(geo.stopS[i % n], geo.stopS[(i + 1) % n]);
      const s = geo.wrap(geo.stopS[i % n] + (segLen * rem) / geo.scheduleSec[i % n]);
      const key = Math.round(s / 10);
      if (!pts.has(key)) pts.set(key, pointAt(green, geo, s));
      const [lat, lon] = pts.get(key)!;
      const fix: TelemetryFix = { vehicleId: "7", callName: "7", routeId: "68", lat, lon, headingDeg: null, speedMps: 6, timestamp: t0 + t * 1000 };
      const r = tracker.ingest(geo, [fix], t0 + t * 1000);
      events.push(...r.events);
      samples.push(...r.samples);
    }
    return { events, samples, tracker };
  }

  it("records stop arrivals and labeled trips from GPS", () => {
    const { events, samples } = drive(1, 1.2, Date.UTC(2026, 10, 30, 15));
    expect(new Set(events.map((e) => e.stop)).size).toBeGreaterThan(geo.stopS.length * 0.8);
    expect(samples.length).toBeGreaterThan(10);
    for (const s of samples) expect(s.actualSec).toBeGreaterThan(0);
  }, 30_000);

  it("learns a slower-than-scheduled line from recorded trips", async () => {
    const t0 = Date.UTC(2026, 10, 30, 15);
    const { events, samples } = drive(1.4, 2, t0);
    const geos = new Map([[geo.lineId, geo]]);
    const model = await fitNetworkModel({ events, samples, geos, previous: null, nowMs: t0 + 3 * 3600_000, version: 1 });
    const t = model.tables[geo.lineId];
    const ratio = t.overall.reduce((a, b) => a + b, 0) / t.schedule.reduce((a, b) => a + b, 0);
    expect(ratio).toBeGreaterThan(1.15);
    // Live prediction from stop 0 to the middle of the line is slower than the schedule says.
    const mid = Math.floor(geo.stopS.length / 2);
    const state = { lineId: geo.lineId, vehicleId: "7", s: geo.stopS[0] + 1, fixMs: t0, fixSpeed: 6, avgSpeed60: 6, stationarySec: 0, inZone: null };
    const learned = predictLine(geo, state, t0, { model, recent: new Map(), precipitationMm: 0 }).find((p) => p.stop === mid)!;
    const sched = predictLine(geo, state, t0, { model: emptyModel(), recent: new Map(), precipitationMm: 0 }).find((p) => p.stop === mid)!;
    expect(learned.sec).toBeGreaterThan(sched.sec * 1.15);
  }, 60_000);
});
