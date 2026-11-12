import { afterEach, describe, expect, it, vi } from "vitest";
import type { WeatherSnapshot } from "@/services/weather";

const { connectionMock, getWeatherSnapshotMock } = vi.hoisted(() => ({
  connectionMock: vi.fn(async () => {}),
  getWeatherSnapshotMock: vi.fn<() => Promise<WeatherSnapshot>>(),
}));

vi.mock("next/server", () => ({ connection: connectionMock }));
vi.mock("@/services/weather", () => ({ getWeatherSnapshot: getWeatherSnapshotMock }));

import { GET } from "@/app/api/weather/route";

describe("GET /api/weather", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns normalized weather data as JSON at request time", async () => {
    const snapshot: WeatherSnapshot = {
      available: true,
      source: "open-meteo",
      precipitationMm: 0.6,
      temperatureC: 12.5,
      condition: "Light rain",
      observedAt: "2026-11-12T00:00",
    };
    getWeatherSnapshotMock.mockResolvedValue(snapshot);

    const response = await GET();

    expect(connectionMock).toHaveBeenCalledOnce();
    expect(getWeatherSnapshotMock).toHaveBeenCalledOnce();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toEqual(snapshot);
  });

  it("returns an unavailable result when the weather service cannot fetch provider data", async () => {
    const snapshot: WeatherSnapshot = {
      available: false,
      error: "Open-Meteo HTTP 503",
    };
    getWeatherSnapshotMock.mockResolvedValue(snapshot);

    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(snapshot);
  });
});
