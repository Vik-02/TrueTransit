import { describe, expect, it } from "vitest";
import { SimController } from "@/lib/sim/controller";

describe("weather mode defaults and overrides", () => {
  it("uses live mode by default and labels simulated fallback honestly when live data is unavailable", () => {
    const sim = new SimController();
    const snapshot = sim.getSnapshot();

    expect(snapshot.weatherMode).toBe("live");
    expect(snapshot.liveWeather).toBeNull();
    expect(snapshot.ctx.weather).toMatchObject({
      precipitationMm: 0,
      temperatureC: 16,
      condition: "Clear",
      source: "simulated",
    });
  });

  it("uses Open-Meteo data when available and retains Clear and Rain demo overrides", () => {
    const sim = new SimController();
    sim.liveWeather = {
      available: true,
      precipitationMm: 1.2,
      temperatureC: 9,
      condition: "Rain",
      observedAt: "2026-11-12T00:00",
    };
    sim.setWeatherMode("live");
    expect(sim.getSnapshot().ctx.weather).toMatchObject({
      precipitationMm: 1.2,
      temperatureC: 9,
      condition: "Rain",
      source: "open-meteo",
      observedAt: "2026-11-12T00:00",
    });

    sim.setWeatherMode("clear");
    expect(sim.getSnapshot().ctx.weather).toMatchObject({
      precipitationMm: 0,
      condition: "Clear",
      source: "simulated",
    });

    sim.setWeatherMode("rain");
    expect(sim.getSnapshot().ctx.weather).toMatchObject({
      precipitationMm: 4,
      temperatureC: 11,
      condition: "Moderate rain",
      source: "demo-control",
    });
  });

  it("returns to live weather mode on reset", () => {
    const sim = new SimController();
    sim.setWeatherMode("rain");
    expect(sim.getSnapshot().weatherMode).toBe("rain");

    sim.reset();

    expect(sim.getSnapshot().weatherMode).toBe("live");
    expect(sim.getSnapshot().ctx.weather.source).toBe("simulated");
  });
});
