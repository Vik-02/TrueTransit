import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CURRENT_TIME = "2026-11-12T00:00";
type WeatherFetch = (input: string, init?: RequestInit) => Promise<Response>;

function openMeteoResponse(current: Record<string, unknown> | null = {
  time: CURRENT_TIME,
  temperature_2m: 12.5,
  precipitation: 0.6,
  weather_code: 61,
}) {
  return new Response(JSON.stringify({ current }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function loadWeatherService() {
  vi.resetModules();
  return import("@/services/weather");
}

describe("getWeatherSnapshot", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-12T05:00:00.000Z"));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("requests current Charlottesville weather and normalizes a valid response", async () => {
    const fetchMock = vi.fn<WeatherFetch>(async () => openMeteoResponse());
    vi.stubGlobal("fetch", fetchMock);
    const { getWeatherSnapshot } = await loadWeatherService();

    const result = await getWeatherSnapshot();

    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "latitude=38.0336&longitude=-78.508",
    );
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "current=temperature_2m,precipitation,weather_code",
    );
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(result).toEqual({
      available: true,
      source: "open-meteo",
      precipitationMm: 0.6,
      temperatureC: 12.5,
      condition: "Light rain",
      observedAt: CURRENT_TIME,
    });
  });

  it("reuses the successful response until its ten-minute cache expires", async () => {
    const fetchMock = vi.fn<WeatherFetch>(async () => openMeteoResponse());
    vi.stubGlobal("fetch", fetchMock);
    const { getWeatherSnapshot } = await loadWeatherService();

    const first = await getWeatherSnapshot();
    await vi.advanceTimersByTimeAsync(9 * 60 * 1000);
    const cached = await getWeatherSnapshot();

    expect(cached).toBe(first);
    expect(fetchMock).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(60 * 1000 + 1);
    await getWeatherSnapshot();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("coalesces concurrent cache misses into one upstream request", async () => {
    let resolveResponse!: (response: Response) => void;
    const fetchMock = vi.fn<WeatherFetch>(
      () =>
        new Promise((resolve) => {
          resolveResponse = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { getWeatherSnapshot } = await loadWeatherService();

    const first = getWeatherSnapshot();
    const second = getWeatherSnapshot();

    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledOnce();

    resolveResponse(openMeteoResponse());
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult).toEqual(secondResult);
    expect(firstResult.available).toBe(true);
  });

  it("uses zero precipitation and an unknown condition for null or unmapped values", async () => {
    const fetchMock = vi.fn<WeatherFetch>(async () =>
      openMeteoResponse({
        time: CURRENT_TIME,
        temperature_2m: 8,
        precipitation: null,
        weather_code: 999,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { getWeatherSnapshot } = await loadWeatherService();

    await expect(getWeatherSnapshot()).resolves.toMatchObject({
      available: true,
      precipitationMm: 0,
      temperatureC: 8,
      condition: "Unknown",
      observedAt: CURRENT_TIME,
    });
  });

  it("returns unavailable when the current-conditions block is missing", async () => {
    const fetchMock = vi.fn<WeatherFetch>(async () => openMeteoResponse(null));
    vi.stubGlobal("fetch", fetchMock);
    const { getWeatherSnapshot } = await loadWeatherService();

    await expect(getWeatherSnapshot()).resolves.toMatchObject({
      available: false,
      error: expect.any(String),
    });
  });

  it("returns unavailable when required fields are missing", async () => {
    const fetchMock = vi.fn<WeatherFetch>(async () =>
      openMeteoResponse({ time: CURRENT_TIME, weather_code: 61 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { getWeatherSnapshot } = await loadWeatherService();

    await expect(getWeatherSnapshot()).resolves.toMatchObject({
      available: false,
      error: expect.any(String),
    });
  });

  it("returns unavailable when the provider responds with an HTTP error", async () => {
    const fetchMock = vi.fn<WeatherFetch>(async () => new Response("upstream error", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const { getWeatherSnapshot } = await loadWeatherService();

    await expect(getWeatherSnapshot()).resolves.toMatchObject({
      available: false,
      error: expect.stringContaining("Open-Meteo HTTP 503"),
    });
  });

  it("returns unavailable when the response body is malformed JSON", async () => {
    const fetchMock = vi.fn<WeatherFetch>(async () => new Response("not json", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { getWeatherSnapshot } = await loadWeatherService();

    await expect(getWeatherSnapshot()).resolves.toMatchObject({
      available: false,
      error: expect.any(String),
    });
  });

  it("returns unavailable when the network request fails", async () => {
    const fetchMock = vi.fn<WeatherFetch>(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);
    const { getWeatherSnapshot } = await loadWeatherService();

    await expect(getWeatherSnapshot()).resolves.toMatchObject({
      available: false,
      error: expect.stringContaining("fetch failed"),
    });
  });

  it("passes a five-second timeout signal and reports timeout failures as unavailable", async () => {
    const timeoutError = new DOMException("The operation timed out", "TimeoutError");
    const timeoutSignal = AbortSignal.abort(timeoutError);
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeoutSignal);
    const fetchMock = vi.fn<WeatherFetch>(async (_input, init) => {
      if (init?.signal?.aborted) throw init.signal.reason;
      return openMeteoResponse();
    });
    vi.stubGlobal("fetch", fetchMock);
    const { getWeatherSnapshot } = await loadWeatherService();

    await expect(getWeatherSnapshot()).resolves.toMatchObject({
      available: false,
      error: expect.stringContaining("timed out"),
    });

    expect(timeoutSpy).toHaveBeenCalledWith(5000);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(timeoutSignal);
  });
});
