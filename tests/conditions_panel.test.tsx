// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ConditionsPanel } from "@/components/dashboard/conditions-panel";
import { LiveController } from "@/lib/live/controller";

describe("ConditionsPanel weather status", () => {
  it("says when live weather is unavailable instead of inventing conditions", () => {
    const sim = new LiveController().getSnapshot();

    render(<ConditionsPanel sim={sim} />);

    const weatherRow = screen.getByText("Weather").parentElement?.parentElement;
    expect(weatherRow).not.toBeNull();
    expect(within(weatherRow!).getByText("Estimate")).toBeInTheDocument();
    expect(within(weatherRow!).getByText("Unavailable")).toBeInTheDocument();
    expect(screen.getByText(/Live weather unavailable; predictions assume dry roads/)).toBeInTheDocument();
  });

  it("shows Open-Meteo source and observation time for live weather", () => {
    const controller = new LiveController();
    controller.liveWeather = {
      available: true,
      precipitationMm: 0.6,
      temperatureC: 12.5,
      condition: "Light rain",
      observedAt: "2026-11-12T00:00",
    };
    controller.ingest({ configured: true, status: "live", vehicles: [] }); // any update republishes
    render(<ConditionsPanel sim={controller.getSnapshot()} />);

    expect(screen.getByText("Open-Meteo")).toBeInTheDocument();
    expect(screen.getByText("Observed 2026-11-12T00:00 (Charlottesville local time).")).toBeInTheDocument();
    expect(screen.queryByText(/Live weather unavailable/)).not.toBeInTheDocument();
  });

  it("explains that traffic without an API key is a typical pattern, not measured", () => {
    render(<ConditionsPanel sim={new LiveController().getSnapshot()} />);
    expect(screen.getByText(/Typical time-of-day pattern/)).toBeInTheDocument();
  });
});
