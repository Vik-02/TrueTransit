// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { route } from "@/lib/route";
import type { CorrectedEta, DriverBreakStatus } from "@/ai/etaEngine";
import { StopDetailsView, StopList, formatCountdown } from "@/components/StopDetailsView";

/**
 * Issue #3: UTS stop details view with history-based ETAs.
 * ETAs here are hand-built fixtures so the UI is tested independently of the model.
 */

const stopIdx = (needle: string) => route.stops.findIndex((s) => s.name.includes(needle));
const CENTRAL = stopIdx("Central Grounds Garage");
const BARRACKS = stopIdx("Barracks Road Shopping Center");
const AT = (h: number, m = 0) => h * 3600 + m * 60;
const NOW = AT(10, 6);

const noBreak: DriverBreakStatus = {
  active: false,
  label: null,
  stopIndex: null,
  stopName: null,
  startedT: null,
  expectedDepartT: null,
  expectedDurationSec: 0,
  remainingSec: 0,
  overdue: false,
};

function eta(over: Partial<CorrectedEta> = {}): CorrectedEta {
  const etaSec = over.etaSec ?? 270;
  return {
    vehicleId: "GL-01",
    stopIndex: CENTRAL,
    etaSec,
    lowSec: etaSec - 60,
    highSec: etaSec + 120,
    method: "learned",
    fallbackReason: null,
    confidence: "high",
    confidenceReasons: [],
    learnedSec: etaSec,
    scheduleSec: etaSec - 20,
    baselineSec: etaSec - 30,
    typicalSec: etaSec - 10,
    layover: { currentStop: null, currentDepartT: null, currentWaitSec: 0, overdueSec: 0, ahead: [], aheadWaitSec: 0 },
    delaySec: 0,
    delayStatus: "on-time",
    trafficAhead: 0.2,
    reportsMatched: 0,
    remainingM: 1500,
    stopsAway: 3,
    boarding: false,
    freshnessSec: 4,
    lastFixT: NOW - 4,
    driverBreak: noBreak,
    breakCompensationSec: 0,
    badges: [],
    ...over,
  };
}

const onBreak = (): CorrectedEta =>
  eta({
    vehicleId: "GL-02",
    etaSec: 13 * 60,
    driverBreak: {
      active: true,
      label: "Driver Break Active",
      stopIndex: BARRACKS,
      stopName: route.stops[BARRACKS].name,
      startedT: AT(10, 3),
      expectedDepartT: AT(10, 15),
      expectedDurationSec: 12 * 60,
      remainingSec: 9 * 60,
      overdue: false,
    },
    layover: { currentStop: BARRACKS, currentDepartT: AT(10, 15), currentWaitSec: 540, overdueSec: 0, ahead: [], aheadWaitSec: 0 },
    breakCompensationSec: 540,
    badges: ["Driver Break Active"],
  });

const delayed = (): CorrectedEta =>
  eta({ vehicleId: "GL-03", etaSec: 17 * 60, delaySec: 360, delayStatus: "delayed", badges: ["Delayed +6m"] });

describe("formatCountdown", () => {
  it("formats seconds as a rider-friendly countdown", () => {
    expect(formatCountdown(0)).toBe("Now");
    expect(formatCountdown(20)).toBe("Now");
    expect(formatCountdown(45)).toBe("0:45");
    expect(formatCountdown(270)).toBe("4:30");
    expect(formatCountdown(12 * 60 + 20)).toBe("12 min");
    expect(formatCountdown(65 * 60)).toBe("1 h 5 min");
  });
});

describe("StopDetailsView", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shows the selected stop and one card per approaching bus, soonest first", () => {
    render(<StopDetailsView stopIndex={CENTRAL} etas={[eta(), onBreak(), delayed()]} asOf={NOW} />);
    expect(screen.getByRole("heading", { name: route.stops[CENTRAL].name })).toBeInTheDocument();
    const list = screen.getByRole("list", { name: `Arrivals at ${route.stops[CENTRAL].name}` });
    const cards = within(list).getAllByRole("listitem");
    expect(cards).toHaveLength(3);
    expect(within(cards[0]).getByText("GL-01")).toBeInTheDocument();
    expect(within(cards[0]).getByText("4:30")).toBeInTheDocument();
  });

  it("shows a 'Driver Break Active' badge and when the bus should leave", () => {
    render(<StopDetailsView stopIndex={CENTRAL} etas={[onBreak()]} asOf={NOW} />);
    expect(screen.getByText("Driver Break Active")).toBeInTheDocument();
    expect(screen.getByText(/Barracks Road Shopping Center.*leaves ~10:15/)).toBeInTheDocument();
  });

  it("shows a 'Delayed +6m' badge for a late bus", () => {
    render(<StopDetailsView stopIndex={CENTRAL} etas={[delayed()]} asOf={NOW} />);
    expect(screen.getByText("Delayed +6m")).toBeInTheDocument();
    expect(screen.queryByText("On time")).not.toBeInTheDocument();
  });

  it("shows 'On time' when there is no delay or break", () => {
    render(<StopDetailsView stopIndex={CENTRAL} etas={[eta()]} asOf={NOW} />);
    expect(screen.getByText("On time")).toBeInTheDocument();
  });

  it("shows 'Boarding' for a bus at the stop", () => {
    render(<StopDetailsView stopIndex={CENTRAL} etas={[eta({ etaSec: 0, boarding: true })]} asOf={NOW} />);
    expect(screen.getByText("Boarding")).toBeInTheDocument();
    expect(screen.getByText("At this stop now")).toBeInTheDocument();
  });

  it("counts down every second between data updates", () => {
    render(<StopDetailsView stopIndex={CENTRAL} etas={[eta({ etaSec: 270 })]} asOf={NOW} />);
    expect(screen.getByText("4:30")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByText("4:00")).toBeInTheDocument();
  });

  it("follows the service clock rate (paused or sped up)", () => {
    const { rerender } = render(<StopDetailsView stopIndex={CENTRAL} etas={[eta({ etaSec: 270 })]} asOf={NOW} clockRate={0} />);
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("4:30")).toBeInTheDocument();
    rerender(<StopDetailsView stopIndex={CENTRAL} etas={[eta({ etaSec: 270 })]} asOf={NOW} clockRate={5} />);
    act(() => vi.advanceTimersByTime(6_000));
    expect(screen.getByText("4:00")).toBeInTheDocument();
  });

  it("updates in real time when new ETAs arrive", () => {
    const { rerender } = render(<StopDetailsView stopIndex={CENTRAL} etas={[eta({ etaSec: 270 })]} asOf={NOW} />);
    act(() => vi.advanceTimersByTime(20_000));
    rerender(<StopDetailsView stopIndex={CENTRAL} etas={[eta({ etaSec: 400, delaySec: 130, badges: ["Delayed +2m"] })]} asOf={NOW + 20} />);
    expect(screen.getByText("6:40")).toBeInTheDocument();
    expect(screen.getByText("Delayed +2m")).toBeInTheDocument();
  });

  it("never counts below zero", () => {
    render(<StopDetailsView stopIndex={CENTRAL} etas={[eta({ etaSec: 40 })]} asOf={NOW} />);
    act(() => vi.advanceTimersByTime(120_000));
    expect(screen.getByText("Now")).toBeInTheDocument();
  });

  it("labels fallback estimates when history can't be used", () => {
    render(
      <StopDetailsView
        stopIndex={CENTRAL}
        etas={[eta({ method: "baseline-fallback", learnedSec: null, fallbackReason: "Historical times unavailable" })]}
        asOf={NOW}
      />,
    );
    expect(screen.getByText("Fallback formula")).toBeInTheDocument();
    expect(screen.getByText(/Historical times unavailable/)).toBeInTheDocument();
  });

  it("labels the historical estimate when no learned correction is in use", () => {
    render(<StopDetailsView stopIndex={CENTRAL} etas={[eta({ method: "historical", learnedSec: null })]} asOf={NOW} />);
    expect(screen.getByText("Historical ETA")).toBeInTheDocument();
  });

  it("expands a card to compare the model estimates", async () => {
    vi.useRealTimers();
    const user = userEvent.setup();
    render(<StopDetailsView stopIndex={CENTRAL} etas={[eta()]} asOf={NOW} />);
    const toggle = screen.getByRole("button", { name: /Learned ETA/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Learned (history + correction)")).toBeInTheDocument();
    expect(screen.getByText("Published schedule (GTFS) + breaks")).toBeInTheDocument();
    expect(screen.getByText("Speed–distance baseline")).toBeInTheDocument();
  });

  it("says so when no bus is reporting", () => {
    render(<StopDetailsView stopIndex={CENTRAL} etas={[]} asOf={NOW} />);
    expect(screen.getByText(/No Gold Line bus is reporting/)).toBeInTheDocument();
  });

  it("labels arrivals as coming from the live TransLoc feed", () => {
    render(<StopDetailsView stopIndex={CENTRAL} etas={[eta()]} asOf={NOW} />);
    expect(screen.getByText("Live TransLoc feed")).toBeInTheDocument();
  });
});

describe("StopList", () => {
  const etasByStop = route.stops.map((s) => (s.index === BARRACKS ? [onBreak()] : s.index === CENTRAL ? [eta()] : []));

  it("lists every Gold Line stop with its next AI-corrected arrival", () => {
    render(<StopList etasByStop={etasByStop} selectedStop={CENTRAL} onSelectStop={() => {}} />);
    const items = screen.getAllByRole("button");
    expect(items).toHaveLength(route.stops.length);
    expect(within(items[CENTRAL]).getByText("5 min")).toBeInTheDocument();
    expect(within(items[BARRACKS]).getByLabelText("Driver Break Active")).toBeInTheDocument();
  });

  it("marks the selected stop", () => {
    render(<StopList etasByStop={etasByStop} selectedStop={CENTRAL} onSelectStop={() => {}} />);
    expect(screen.getAllByRole("button")[CENTRAL]).toHaveAttribute("aria-current", "true");
  });

  it("selects a stop when it is clicked", async () => {
    const user = userEvent.setup();
    const onSelectStop = vi.fn();
    render(<StopList etasByStop={etasByStop} selectedStop={CENTRAL} onSelectStop={onSelectStop} />);
    await user.click(screen.getByRole("button", { name: new RegExp(route.stops[BARRACKS].name) }));
    expect(onSelectStop).toHaveBeenCalledWith(BARRACKS);
  });

  it("clicking a stop opens its details with countdowns and badges", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [stop, setStop] = useState(CENTRAL);
      return (
        <>
          <StopList etasByStop={etasByStop} selectedStop={stop} onSelectStop={setStop} />
          <StopDetailsView stopIndex={stop} etas={etasByStop[stop]} asOf={NOW} />
        </>
      );
    }
    render(<Harness />);
    expect(screen.getByRole("heading", { name: route.stops[CENTRAL].name })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: new RegExp(route.stops[BARRACKS].name) }));
    expect(screen.getByRole("heading", { name: route.stops[BARRACKS].name })).toBeInTheDocument();
    expect(screen.getAllByText("13 min").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Driver Break Active").length).toBeGreaterThan(0);
  });
});
