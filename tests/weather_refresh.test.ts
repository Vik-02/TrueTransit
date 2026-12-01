/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveController } from "@/lib/live/controller";

const WEATHER_REFRESH_MS = 10 * 60 * 1000;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function flushPromises() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe("weather refresh lifecycle", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("refreshes every ten minutes, avoids overlapping requests, and stops its timer", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-12T05:00:00.000Z"));
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    let resolveInitialWeather!: (response: Response) => void;
    let weatherRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/weather") {
        weatherRequests++;
        if (weatherRequests === 1) {
          return new Promise<Response>((resolve) => {
            resolveInitialWeather = resolve;
          });
        }
        return jsonResponse({
          available: true,
          source: "open-meteo",
          precipitationMm: 0,
          temperatureC: 12,
          condition: "Clear",
          observedAt: "2026-11-12T00:00",
        });
      }
      if (url === "/api/traffic") return jsonResponse({ available: false, configured: false });
      if (url === "/api/vehicles") return jsonResponse({ configured: false });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const controller = new LiveController();
    controller.start();
    expect(weatherRequests).toBe(1);

    await vi.advanceTimersByTimeAsync(WEATHER_REFRESH_MS);
    expect(weatherRequests).toBe(1);

    resolveInitialWeather(jsonResponse({
      available: true,
      source: "open-meteo",
      precipitationMm: 0.2,
      temperatureC: 10,
      condition: "Light rain",
      observedAt: "2026-11-12T00:00",
    }));
    await flushPromises();

    await vi.advanceTimersByTimeAsync(WEATHER_REFRESH_MS);
    await flushPromises();
    expect(weatherRequests).toBe(2);

    controller.stop();
    await vi.advanceTimersByTimeAsync(WEATHER_REFRESH_MS * 2);
    await flushPromises();
    expect(weatherRequests).toBe(2);
  });
});
