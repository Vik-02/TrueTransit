// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ConditionsPanel } from "@/components/dashboard/conditions-panel";
import { SimController } from "@/lib/sim/controller";

describe("ConditionsPanel weather status", () => {
  it("labels the simulated fallback when live weather is unavailable", () => {
    const sim = new SimController().getSnapshot();

    render(<ConditionsPanel sim={sim} />);

    const weatherRow = screen.getByText("Weather").parentElement?.parentElement;
    expect(weatherRow).not.toBeNull();
    expect(within(weatherRow!).getByText("Simulated")).toBeInTheDocument();
    expect(screen.getByText("Live weather unavailable; showing simulated fallback.")).toBeInTheDocument();
  });

  it("shows Open-Meteo source and observation time for live weather", () => {
    const controller = new SimController();
    controller.liveWeather = {
      available: true,
      precipitationMm: 0.6,
      temperatureC: 12.5,
      condition: "Light rain",
      observedAt: "2026-11-12T00:00",
    };
    controller.setWeatherMode("live");
    const sim = controller.getSnapshot();

    render(<ConditionsPanel sim={sim} />);

    expect(screen.getByText("Open-Meteo")).toBeInTheDocument();
    expect(screen.getByText("Observed 2026-11-12T00:00 (Charlottesville local time).")).toBeInTheDocument();
    expect(screen.queryByText(/Live weather unavailable/)).not.toBeInTheDocument();
  });

  it("does not describe intentional demo overrides as live-weather fallback", () => {
    const controller = new SimController();
    controller.setWeatherMode("rain");

    render(<ConditionsPanel sim={controller.getSnapshot()} />);

    expect(screen.getByText("Demo control")).toBeInTheDocument();
    expect(screen.queryByText(/Live weather unavailable/)).not.toBeInTheDocument();
  });
});
