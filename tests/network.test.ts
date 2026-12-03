import { describe, expect, it } from "vitest";
import type { TransitLine } from "@/lib/lines";
import { arrivalsAtStation, buildNetwork, memberKey, pathBetween, planTrips, type Endpoint, type RideLeg, type Run } from "@/lib/network";
import utsSnapshot from "@/data/lines-uts.json";
import catLines from "@/data/lines-cat.json";

// Stations ~450 m apart along a meridian, so none are within transfer-walk range.
const P = (k: number): [number, number] => [38.03 + k * 0.004, -78.5];
const stop = (id: string, k: number, extra: Record<string, unknown> = {}) => ({ id, name: `Stop ${id}`, lat: P(k)[0], lon: P(k)[1], ...extra });

const LINES: TransitLine[] = [
  {
    id: "uts-1", agency: "uts", sourceRouteId: "1", name: "Line A", color: "#ffdd00",
    // A real loop: north along the stops, back south on a street ~870 m east.
    paths: [[P(0), P(1), P(2), [P(2)[0], -78.49], [P(0)[0], -78.49], P(0)]],
    stops: [stop("a1", 0, { addressId: "1", secondsToNext: 120 }), stop("a2", 1, { addressId: "2", secondsToNext: 120 }), stop("a3", 2, { addressId: "3", secondsToNext: 120 })],
  },
  {
    id: "uts-2", agency: "uts", sourceRouteId: "2", name: "Line B", color: "#0c8103",
    paths: [[P(1), P(3), P(1)]],
    stops: [{ ...stop("b1", 1, { addressId: "2" }), name: "Other name for a2" }, stop("b2", 3, { addressId: "4" })],
  },
  {
    id: "cat-7", agency: "cat", sourceRouteId: "7", name: "Route 7", color: "#752b8f",
    paths: [[P(2), P(5)]],
    // c1 is ~10 m from a3: same station. c2 is far away.
    stops: [{ id: "c1", name: "Emmet at A3", lat: P(2)[0] + 0.00009, lon: P(2)[1] }, stop("c2", 5)],
  },
];

const NOW = 1_796_000_000_000;
const s = (sec: number) => NOW + sec * 1000;
const RUNS: Run[] = [
  // Bus on line A, next passes: a2 in 1 min, a3 in 3 min, a1 in 5 min.
  { lineId: "uts-1", key: "uts-1:bus1", label: "Bus 1", source: "truetransit", loop: true, calls: [{ stopId: "a2", at: s(60) }, { stopId: "a3", at: s(180) }, { stopId: "a1", at: s(300) }] },
  // Bus on line B: b1 in 8 min, b2 in 12 min.
  { lineId: "uts-2", key: "uts-2:bus2", label: "Bus 2", source: "truetransit", loop: true, calls: [{ stopId: "b1", at: s(480) }, { stopId: "b2", at: s(720) }] },
  // Scheduled CAT trip: c1 in 10 min, c2 in 15 min.
  { lineId: "cat-7", key: "cat-7:t1", headsign: "Outbound", source: "schedule", loop: false, calls: [{ stopId: "c1", at: s(600) }, { stopId: "c2", at: s(900) }] },
];

const net = buildNetwork(LINES);
const st = (lineId: string, stopId: string) => net.stationOf.get(memberKey(lineId, stopId))!;
const at = (lineId: string, stopId: string): Endpoint => ({ kind: "station", stationId: st(lineId, stopId) });
const rides = (legs: { kind: string }[]) => legs.filter((l): l is RideLeg => l.kind === "ride");

describe("buildNetwork", () => {
  it("merges the same address across UTS lines and nearby stops across agencies", () => {
    expect(st("uts-1", "a2")).toBe(st("uts-2", "b1"));
    expect(st("uts-1", "a3")).toBe(st("cat-7", "c1"));
    expect(net.stations).toHaveLength(5);
    const a2 = net.stationById.get(st("uts-1", "a2"))!;
    expect(a2.lineIds).toEqual(["uts-1", "uts-2"]);
    // UTS names win over CAT names at a shared station.
    expect(net.stationById.get(st("cat-7", "c1"))!.name).toBe("Stop a3");
  });

  it("knows loop lap times from TransLoc's segment times", () => {
    expect(net.lapSec.get("uts-1")).toBe(360);
    expect(net.lapSec.has("uts-2")).toBe(false);
  });
});

describe("arrivalsAtStation", () => {
  it("lists every line at a station with its next arrivals", () => {
    const res = arrivalsAtStation(net, st("uts-1", "a3"), RUNS, NOW);
    expect(res.map((r) => [r.line.id, r.arrivals.map((a) => a.at)])).toEqual([
      ["uts-1", [s(180)]],
      ["cat-7", [s(600)]],
    ]);
  });

  it("does not offer a scheduled trip's last stop as a departure", () => {
    const res = arrivalsAtStation(net, st("cat-7", "c2"), RUNS, NOW);
    expect(res[0].arrivals).toEqual([]);
  });
});

describe("planTrips", () => {
  it("stays on the bus to the destination instead of getting off early and walking", () => {
    // d1 -> d2 -> d3 on one street; d2 is ~220 m (a short walk) before the destination d3.
    const Q = (m: number): [number, number] => [38.05 + m / 111_320, -78.52];
    const line: TransitLine = {
      id: "uts-9", agency: "uts", sourceRouteId: "9", name: "Line D", color: "#123456",
      paths: [[Q(0), Q(1500), Q(1720), [Q(1720)[0], -78.51], Q(0)]],
      stops: [{ id: "d1", name: "D1", lat: Q(0)[0], lon: Q(0)[1] }, { id: "d2", name: "D2", lat: Q(1500)[0], lon: Q(1500)[1] }, { id: "d3", name: "D3", lat: Q(1720)[0], lon: Q(1720)[1] }],
    };
    const n = buildNetwork([line]);
    const runs: Run[] = [{ lineId: "uts-9", key: "uts-9:bus", source: "truetransit", loop: true, calls: [{ stopId: "d1", at: s(60) }, { stopId: "d2", at: s(240) }, { stopId: "d3", at: s(300) }] }];
    const stn = (id: string): Endpoint => ({ kind: "station", stationId: n.stationOf.get(memberKey("uts-9", id))! });
    const { options } = planTrips(n, runs, stn("d1"), stn("d3"), NOW);
    expect(options[0].legs.map((l) => l.kind)).toEqual(["ride"]);
    expect(rides(options[0].legs)[0].toStopId).toBe("d3");
    expect(options[0].arriveAt).toBe(s(300));
  });

  it("finds a direct ride", () => {
    const { options } = planTrips(net, RUNS, at("uts-1", "a2"), at("uts-2", "b2"), NOW);
    expect(options).toHaveLength(1);
    const [r] = rides(options[0].legs);
    expect(r).toMatchObject({ lineId: "uts-2", depart: s(480), arrive: s(720) });
    expect(options[0].transfers).toBe(0);
  });

  it("adds a lap when the destination's next pass comes before boarding", () => {
    const { options } = planTrips(net, RUNS, at("uts-1", "a1"), at("uts-1", "a3"), NOW);
    const [r] = rides(options[0].legs);
    expect(r).toMatchObject({ depart: s(300), arrive: s(180 + 360), lapEstimate: true });
  });

  it("plans one transfer when no single line connects the two", () => {
    const { options } = planTrips(net, RUNS, at("uts-1", "a3"), at("uts-2", "b2"), NOW);
    expect(options.length).toBeGreaterThan(0);
    const legs = rides(options[0].legs);
    expect(legs.map((l) => l.lineId)).toEqual(["uts-1", "uts-2"]);
    expect(legs[0]).toMatchObject({ depart: s(180) }); // a3 -> a1 (s300) -> a2 (s60 + lap = s420)
    expect(legs[0].arrive).toBe(s(420));
    expect(legs[1]).toMatchObject({ depart: s(480), arrive: s(720) });
    expect(options[0].transfers).toBe(1);
  });

  it("rejects transfers too tight to make", () => {
    const tight: Run[] = [RUNS[0], { ...RUNS[1], calls: [{ stopId: "b1", at: s(440) }, { stopId: "b2", at: s(700) }] }];
    expect(planTrips(net, tight, at("uts-1", "a3"), at("uts-2", "b2"), NOW).options).toEqual([]);
  });

  it("uses the CAT timetable, and walks from a map point to the nearest stop", () => {
    const from: Endpoint = { kind: "point", lat: P(2)[0] + 0.002, lon: P(2)[1], label: "My location" }; // ~220 m from a3/c1
    const { options } = planTrips(net, RUNS, from, at("cat-7", "c2"), NOW);
    expect(options).toHaveLength(1);
    expect(options[0].legs[0]).toMatchObject({ kind: "walk", from: "My location", to: "Stop a3" });
    expect(rides(options[0].legs)[0]).toMatchObject({ lineId: "cat-7", depart: s(600), arrive: s(900) });
    expect(options[0].leaveAt).toBeLessThan(s(600));
    expect(options[0].sources).toEqual(["schedule"]);
  });

  it("skips buses you can't walk to in time", () => {
    const from: Endpoint = { kind: "point", lat: P(1)[0] + 0.003, lon: P(1)[1], label: "Far" }; // ~330 m from a2: ~5 min walk
    const res = planTrips(net, RUNS, from, at("uts-1", "a3"), NOW);
    // The bus is at a2 in 1 min (can't make it); B's bus doesn't go to a3.
    expect(res.options.every((o) => rides(o.legs)[0].depart >= s(300))).toBe(true);
  });

  it("reports when nothing is within walking distance", () => {
    const res = planTrips(net, RUNS, { kind: "point", lat: 37, lon: -79, label: "Far away" }, at("uts-1", "a1"), NOW);
    expect(res.noAccessFrom).toBe(true);
    expect(res.options).toEqual([]);
  });

  it("offers walking for short trips", () => {
    const res = planTrips(net, RUNS, at("uts-1", "a1"), at("uts-1", "a2"), NOW);
    expect(res.walk?.distanceM).toBeGreaterThan(400);
    expect(res.walk?.sec).toBeGreaterThan(300);
  });
});

describe("pathBetween", () => {
  it("follows a loop past its start", () => {
    const p = pathBetween(LINES[0], "a3", "a2");
    expect(p[0]).toEqual(P(2));
    expect(p[p.length - 1]).toEqual(P(1));
    expect(p).toContainEqual(P(0));
  });
});

describe("real catalog", () => {
  const real = buildNetwork([...(utsSnapshot.lines as TransitLine[]), ...(catLines.lines as TransitLine[])]);
  it("shares stations between UTS lines and with nearby CAT stops", () => {
    const shared = real.stations.filter((s) => s.lineIds.length > 1);
    expect(shared.length).toBeGreaterThan(20);
    expect(real.stations.some((s) => s.lineIds.some((l) => l.startsWith("uts")) && s.lineIds.some((l) => l.startsWith("cat")))).toBe(true);
    // Every stop belongs to exactly one station.
    const members = real.stations.reduce((a, s) => a + s.members.length, 0);
    const stops = real.lines.reduce((a, l) => a + l.stops.length, 0);
    expect(members).toBe(stops);
  });

  it("knows the Gold Line lap from TransLoc segment times", () => {
    expect(real.lapSec.get("uts-67")).toBeGreaterThan(15 * 60);
    expect(real.lapSec.get("uts-67")).toBeLessThan(45 * 60);
  });
});

describe("pathBetween on a shape that passes a street twice", () => {
  // Out along x = 0..3 at y = 0, back along y = 0.0003 (~33 m north), like Emmet St both ways.
  const Q = (x: number, y = 0): [number, number] => [38.03 + y, -78.5 + x * 0.004];
  const line: TransitLine = {
    id: "cat-x", agency: "cat", sourceRouteId: "x", name: "X", color: "#000000",
    paths: [[Q(0), Q(3), Q(3, 0.0003), Q(0, 0.0003)]],
    stops: [
      { id: "s1", name: "s1", lat: Q(1)[0], lon: Q(1)[1] },
      { id: "s2", name: "s2", lat: Q(2)[0], lon: Q(2)[1] },
    ],
  };
  it("takes the short forward stretch, not the trip around the far end", () => {
    const p = pathBetween(line, "s1", "s2");
    const lons = p.map((q) => q[1]);
    expect(Math.max(...lons)).toBeLessThanOrEqual(Q(2)[1] + 1e-9);
    expect(p.every((q) => Math.abs(q[0] - 38.03) < 1e-4)).toBe(true);
  });
});
