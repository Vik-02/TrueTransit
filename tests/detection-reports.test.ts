import { describe, expect, it } from "vitest";
import {
  classifyStationary,
  ExtendedStopDetector,
  EXTENDED_AT_STOP_SEC,
  EXTENDED_OFF_STOP_SEC,
} from "@/ai/detection";
import { categorizeDescription, makeReport } from "@/lib/reports";
import { expectedLayoverDeparture, route } from "@/lib/route";
import type { VehicleObservation } from "@/ai/eta/observation";

describe("classifyStationary", () => {
  it("ignores brief pauses", () => {
    expect(classifyStationary(5, 3)).toBeNull();
  });
  it("treats normal boarding as normal dwell", () => {
    expect(classifyStationary(60, 3)).toBe("normal-dwell");
  });
  it("flags long stops at a stop as possible extended stops", () => {
    expect(classifyStationary(EXTENDED_AT_STOP_SEC, 3)).toBe("possible-extended-stop");
  });
  it("uses a longer threshold away from stops (signals, traffic)", () => {
    expect(classifyStationary(EXTENDED_AT_STOP_SEC + 10, null)).toBe("normal-dwell");
    expect(classifyStationary(EXTENDED_OFF_STOP_SEC, null)).toBe("possible-extended-stop");
  });
  it("treats a parked bus at a known break point as a layover until past its expected departure", () => {
    const L = route.layoverStops[0];
    const arrive = 10 * 3600 + 35 * 60; // 10:35 -> leaves on the 10:45 mark (4-12 min later)
    expect(expectedLayoverDeparture(arrive)).toBe(10 * 3600 + 45 * 60);
    expect(classifyStationary(10 * 60, L, arrive + 10 * 60)).toBe("scheduled-layover");
    expect(classifyStationary(30 * 60, L, arrive + 30 * 60)).toBe("possible-extended-stop");
    // Same long stop at an ordinary stop is flagged.
    expect(classifyStationary(10 * 60, 5, arrive + 10 * 60)).toBe("possible-extended-stop");
  });

  it("uses a typical 7.5 min rest when no quarter-hour mark falls 4-12 min after arrival", () => {
    const arrive = 10 * 3600 + 32 * 60 + 30; // next eligible mark 10:45 is 12.5 min away
    expect(expectedLayoverDeparture(arrive)).toBe(arrive + 7.5 * 60);
  });
});

describe("ExtendedStopDetector", () => {
  const obs = (stationarySec: number): VehicleObservation => ({
    vehicleId: "GL-02",
    s: 6467,
    freshnessSec: 2,
    fixSpeed: 0,
    avgSpeed60: 0,
    stationarySec,
    stationaryStop: 21,
    lastFixT: 0,
  });

  it("logs an inferred, unconfirmed event once and closes it when the bus moves", () => {
    const d = new ExtendedStopDetector();
    d.update([obs(60)], 1000);
    expect(d.log).toHaveLength(0);
    d.update([obs(200)], 1140);
    d.update([obs(260)], 1200);
    expect(d.log).toHaveLength(1);
    expect(d.log[0].confirmed).toBe(false);
    expect(d.log[0].category).toBe("possible-extended-stop");
    expect(d.log[0].basis).toMatch(/Inferred from GPS/);
    d.update([{ ...obs(0), stationaryStop: null }], 1210);
    expect(d.active()).toHaveLength(0);
    expect(d.log[0].endT).toBe(1210);
  });
});

describe("rider report categorization", () => {
  it("categorizes free text locally by keyword", () => {
    expect(categorizeDescription("Bus has been parked forever").category).toBe("extended-stop");
    expect(categorizeDescription("it drove past my stop").category).toBe("did-not-stop");
    expect(categorizeDescription("totally packed, couldn't board").category).toBe("crowded");
    expect(categorizeDescription("running really late").category).toBe("delayed");
    expect(categorizeDescription("the AC is broken").category).toBe("other");
  });

  it("applies categorization only to 'Other' reports and trims long text", () => {
    const r = makeReport({ category: "other", stopIndex: 1, vehicleId: null, description: "Shuttle is late " + "x".repeat(400), simT: 0, sessionId: "s" });
    expect(r.effectiveCategory).toBe("delayed");
    expect(r.description.length).toBeLessThanOrEqual(280);
    const c = makeReport({ category: "crowded", stopIndex: 1, vehicleId: null, description: "late", simT: 0, sessionId: "s" });
    expect(c.effectiveCategory).toBe("crowded");
  });
});
