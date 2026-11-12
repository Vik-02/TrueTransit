// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ConditionsPanel } from "@/components/dashboard/conditions-panel";
import { StopDetailsView } from "@/components/StopDetailsView";
import { SimController } from "@/lib/sim/controller";
import { EtaEngine, defaultContext } from "@/ai/etaEngine";
import { fitGameDayProfile } from "@/ai/eta/gameDayBaseline";
import { parseGames } from "@/lib/gameDay";
import { futureGame, historyFixture } from "./fixtures/game-day";
import { route } from "@/lib/route";

const nowMs = Date.parse("2026-11-07T19:00:00Z");
const config = { enabled: true, games: parseGames([futureGame]), bundle: { version: 1 as const, profile: fitGameDayProfile(historyFixture()), model: null }, error: null };

describe("Gold Line game day UI", () => {
  it("shows the scheduled phase, source and fixture provenance honestly", () => {
    const sim = new SimController(() => nowMs);
    sim.ingestGameDay(config);
    render(<ConditionsPanel sim={sim.getSnapshot()} />);
    expect(screen.getByText(/Football game day/)).toBeInTheDocument();
    expect(screen.getByText(/Pregame/)).toBeInTheDocument();
    expect(screen.getByText(/Fixture schedule/)).toBeInTheDocument();
    expect(screen.getByText(/Fixture data.*not measured history/i)).toBeInTheDocument();
  });
  it("does not imply that missing history or a disabled feature improves predictions", () => {
    render(<ConditionsPanel sim={new SimController(() => nowMs).getSnapshot()} />);
    expect(screen.getByText(/Game day estimates are off/)).toBeInTheDocument();
  });
  it("labels an expected historical adjustment separately from a measured delay", () => {
    const obs = { vehicleId: "bus", s: 0, fixSpeed: 5, avgSpeed60: 5, stationarySec: 0, stationaryStop: null, freshnessSec: 0, lastFixT: 14 * 3600 };
    const p = new EtaEngine().predictFor(obs, 1, 14 * 3600, { ctx: defaultContext(14 * 3600, true), gameDay: { ...config, bundle: config.bundle!, nowMs } });
    render(<StopDetailsView stopIndex={1} etas={[p]} asOf={14 * 3600} />);
    expect(screen.getByText(/Expected game day adjustment/)).toBeInTheDocument();
    expect(screen.getByText(/Historical game day estimate/)).toBeInTheDocument();
    expect(screen.queryByText("Fallback formula")).not.toBeInTheDocument();
  });
  it("withholds stale route predictions as a bus detours away from supported geometry", () => {
    const sim = new SimController(() => nowMs);
    sim.ingestGameDay(config);
    const p = route.pointAt(0);
    const fix = { vehicleId: "bus", callName: "1", routeId: "67", lat: p.lat, lon: p.lon, timestamp: nowMs, speedMps: 5, headingDeg: 0 };
    sim.ingestLive({ configured: true, status: "live", stale: false, vehicles: [fix] });
    sim.ingestLive({ configured: true, status: "live", stale: false, vehicles: [{ ...fix, timestamp: nowMs + 1000, lat: p.lat + 0.02 }] });
    expect(sim.getSnapshot().predictionsByStop.flat().some((p) => p.vehicleId === "bus")).toBe(false);
    render(<ConditionsPanel sim={sim.getSnapshot()} />);
    expect(screen.getByText(/off the supported route.*estimates unavailable/i)).toBeInTheDocument();
  });
  it("ignores delayed off-route telemetry rather than erasing a newer valid position", () => {
    const sim = new SimController(() => nowMs);
    sim.ingestGameDay(config);
    const p = route.pointAt(0);
    const fix = { vehicleId: "bus", callName: "1", routeId: "67", lat: p.lat, lon: p.lon, timestamp: nowMs, speedMps: 5, headingDeg: 0 };
    sim.ingestLive({ configured: true, status: "live", vehicles: [fix] });
    sim.ingestLive({ configured: true, status: "live", vehicles: [{ ...fix, timestamp: nowMs - 1000, lat: p.lat + 0.02 }] });
    expect(sim.getSnapshot().mode).toBe("live");
    expect(sim.getSnapshot().football?.unsupportedVehicles).toBe(0);
  });
});
