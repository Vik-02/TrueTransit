import { describe, expect, it } from "vitest";
import { route } from "@/lib/route";
import { fitGameDayProfile, estimateGameDay, validateProfile } from "@/ai/eta/gameDayBaseline";
import { parseGames } from "@/lib/gameDay";
import { futureGame, historyFixture } from "./fixtures/game-day";

const nowMs = Date.parse("2026-11-07T19:00:00Z");
const schedule = parseGames([futureGame]);
const fit = () => fitGameDayProfile(historyFixture());
const estimate = (s = route.stops[0].distanceAlongM, targetStop = 1) => estimateGameDay(fit(), schedule, s, targetStop, nowMs);

describe("historical game day baseline", () => {
  it("learns ordinary time and shrinks extra delay according to independent games", () => {
    const result = estimate();
    expect(result.ordinarySec).toBeCloseTo(100);
    expect(result.delaySec).toBeCloseTo(40); // 100 extra seconds * 2 games / (2 + 3)
    expect(result).toMatchObject({ status: "ready", matchedGames: 2, phase: "pregame" });
  });
  it("weights only the remaining segment length, including loop wraparound", () => {
    const s = route.stops[0].distanceAlongM + route.segments[0].lengthM / 2;
    expect(estimate(s).delaySec).toBeCloseTo(20, 1);
    const last = route.stops.length - 1;
    expect(estimate(route.stops[last].distanceAlongM, 0).delaySec).toBeCloseTo(40);
  });
  it("does not allow multiple buses from one game to masquerade as multiple games", () => {
    const history = historyFixture();
    const one = history.samples.filter((r) => !r.gameId || r.gameId === "game-0");
    const profile = fitGameDayProfile({ ...history, samples: [...one, ...one.map((r) => ({ ...r, vehicleId: "other-bus" }))] });
    expect(estimateGameDay(profile, schedule, 0, 1, nowMs)).toMatchObject({ status: "insufficient-history", delaySec: 0 });
  });
  it("leaves ordinary dates and unknown events unadjusted", () => {
    expect(estimateGameDay(fit(), schedule, 0, 1, Date.parse("2026-11-09T19:00:00Z"))).toMatchObject({ status: "inactive", delaySec: 0 });
    expect(estimateGameDay(fit(), [], 0, 1, nowMs).delaySec).toBe(0);
  });
  it("falls back for missing comparable ordinary history or unsupported event time bins", () => {
    const history = historyFixture();
    const profile = fitGameDayProfile({ ...history, samples: history.samples.filter((r) => r.gameId) });
    expect(estimateGameDay(profile, schedule, 0, 1, nowMs).status).toBe("insufficient-history");
    expect(estimateGameDay(fit(), schedule, 0, 1, Date.parse("2026-11-07T23:30:00Z"))).toMatchObject({ status: "insufficient-history", delaySec: 0 });
  });
  it("does not double count measured driver breaks", () => {
    const history = historyFixture();
    // Ingestion already subtracted measured rests; fitting uses actualSec only.
    const profile = fitGameDayProfile({ ...history, samples: history.samples.map((r) => ({ ...r, layoverSec: 600 })) });
    expect(estimateGameDay(profile, schedule, 0, 1, nowMs).delaySec).toBeCloseTo(40);
  });
  it("rejects mismatched geometry and malformed saved profiles", () => {
    expect(validateProfile(fit())).toBe(true);
    expect(validateProfile({ ...fit(), routeFingerprint: "different" })).toBe(false);
    expect(validateProfile({ ...fit(), ordinary: [{ meanSec: NaN }] })).toBe(false);
    expect(validateProfile(null)).toBe(false);
  });
});
