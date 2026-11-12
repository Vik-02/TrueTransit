import { describe, expect, it } from "vitest";
import { route } from "@/lib/route";
import { parseGames, resolveGame } from "@/lib/gameDay";
import { prepareHistory, splitHistory } from "@/ai/eta/gameDayHistory";

export const games = [{
  id: "home-1", name: "Fixture home game", home: true, cancelled: false,
  kickoffAt: "2026-11-07T20:00:00Z", endsAt: "2026-11-07T23:00:00Z",
  impactStartsAt: "2026-11-07T17:00:00Z", impactEndsAt: "2026-11-08T02:00:00Z",
  source: "Test fixture, not an official schedule",
}];
export const segment = (over = {}) => ({
  routeId: "67", vehicleId: "bus-1", fromStopId: route.stops[0].id,
  toStopId: route.stops[1].id, observedAt: "2026-11-07T19:00:00Z",
  arrivedAt: "2026-11-07T19:05:00Z", speedMps: 5, layoverSec: 0,
  maxGpsGapSec: 10, maxOffRouteM: 10, ...over,
});
export const document = (segments = [segment()]) => ({
  version: 1, provenance: "fixture", source: "Hand-authored test data", segments,
});

describe("football event windows", () => {
  it("validates explicit event times and resolves half-open phase boundaries", () => {
    const schedule = parseGames(games);
    expect(resolveGame(schedule, Date.parse(games[0].impactStartsAt))?.phase).toBe("pregame");
    expect(resolveGame(schedule, Date.parse(games[0].kickoffAt))?.phase).toBe("in-game");
    expect(resolveGame(schedule, Date.parse(games[0].endsAt))?.phase).toBe("postgame");
    expect(resolveGame(schedule, Date.parse(games[0].impactEndsAt))).toBeNull();
    expect(resolveGame(schedule, Date.parse("2026-11-07T16:59:59Z"))).toBeNull();
  });
  it("uses absolute timestamps across midnight and daylight saving changes", () => {
    expect(resolveGame(parseGames(games), Date.parse("2026-11-07T20:30:00-05:00"))?.phase).toBe("postgame");
    const dst = [{ ...games[0], impactStartsAt: "2026-11-01T00:00:00-04:00", kickoffAt: "2026-11-01T01:00:00-04:00", endsAt: "2026-11-01T01:30:00-05:00", impactEndsAt: "2026-11-01T03:00:00-05:00" }];
    expect(resolveGame(parseGames(dst), Date.parse("2026-11-01T01:15:00-05:00"))?.phase).toBe("in-game");
  });
  it("ignores away and cancelled games and applies updated kickoff times", () => {
    for (const over of [{ home: false }, { cancelled: true }]) {
      expect(resolveGame(parseGames([{ ...games[0], ...over }]), Date.parse(games[0].kickoffAt))).toBeNull();
    }
    const updated = parseGames([{ ...games[0], kickoffAt: "2026-11-07T21:00:00Z" }]);
    expect(resolveGame(updated, Date.parse(games[0].kickoffAt))?.phase).toBe("pregame");
    expect(resolveGame([], Date.now())).toBeNull();
  });
  it("rejects invalid, ambiguous, duplicate, or overlapping schedules", () => {
    for (const over of [{ kickoffAt: "2026-11-07T15:00:00" }, { endsAt: "bad" }, { impactEndsAt: games[0].kickoffAt }, { source: "" }]) {
      expect(() => parseGames([{ ...games[0], ...over }])).toThrow();
    }
    expect(() => parseGames([...games, ...games])).toThrow();
    expect(() => parseGames([...games, { ...games[0], id: "other" }])).toThrow();
  });
  it("rejects impossible calendar dates instead of silently normalising them", () => {
    expect(() => parseGames([{ ...games[0], impactStartsAt: "2026-02-30T12:00:00Z" }])).toThrow();
  });
});

describe("historical Gold Line segment ingestion", () => {
  it("keeps route 67 samples, tags games and removes measured layover time", () => {
    const result = prepareHistory(document([segment({ layoverSec: 60 }), segment({ routeId: "59" })]), parseGames(games));
    expect(result.samples).toHaveLength(1);
    expect(result.samples[0]).toMatchObject({ gameId: "home-1", phase: "pregame", actualSec: 240, minutesToKickoff: 60, fromStop: 0 });
    expect(result.rejected).toHaveLength(1);
    expect(result.provenance).toBe("fixture");
  });
  it("rejects missing GPS quality, long gaps, off-route and nonadjacent segments", () => {
    const rows = [segment({ maxGpsGapSec: undefined }), segment({ maxGpsGapSec: 91 }), segment({ maxOffRouteM: 76 }), segment({ toStopId: route.stops[3].id }), segment({ arrivedAt: "bad" }), segment({ layoverSec: 400 }), segment({ speedMps: -1 })];
    const result = prepareHistory(document(rows), parseGames(games));
    expect(result.samples).toEqual([]);
    expect(result.rejected).toHaveLength(rows.length);
  });
  it("deduplicates segments and groups overnight ordinary trips by local date", () => {
    const row = segment({ observedAt: "2026-11-10T02:00:00Z", arrivedAt: "2026-11-10T02:05:00Z" });
    const result = prepareHistory(document([row, row]), []);
    expect(result.samples).toHaveLength(1);
    expect(result.samples[0]).toMatchObject({ gameId: null, group: "day:2026-11-09" });
  });
  it("keeps whole games and ordinary days together with deterministic disjoint splits", () => {
    const rows = Array.from({ length: 12 }, (_, i) => segment({ observedAt: `2026-10-${String(i + 10).padStart(2, "0")}T18:00:00Z`, arrivedAt: `2026-10-${String(i + 10).padStart(2, "0")}T18:05:00Z` }));
    const samples = prepareHistory(document([...rows, ...rows.map((r) => ({ ...r, vehicleId: "bus-2" })), segment()]), parseGames(games)).samples;
    const split = splitHistory(samples);
    expect(split).toEqual(splitHistory(samples));
    const groups = [split.train, split.validation, split.test].map((s) => new Set(s.map((r) => r.group)));
    expect(groups.every((a, i) => groups.every((b, j) => i === j || [...a].every((x) => !b.has(x))))).toBe(true);
    expect(split.train.length + split.validation.length + split.test.length).toBe(samples.length);
  });
  it("requires dataset provenance instead of presenting fixtures as recorded history", () => {
    expect(() => prepareHistory({ segments: [] }, [])).toThrow();
  });
  it("groups all dates touched by an overnight game, including after its impact window", () => {
    const overnight = parseGames([{ ...games[0], endsAt: "2026-11-08T05:30:00Z", impactEndsAt: "2026-11-08T07:00:00Z" }]);
    const row = segment({ observedAt: "2026-11-08T08:00:00Z", arrivedAt: "2026-11-08T08:05:00Z" });
    expect(prepareHistory(document([row]), overnight).samples[0]).toMatchObject({ gameId: null, group: "game:home-1" });
  });
});
