
/**
 * Current Charlottesville weather from Open-Meteo (free, no API key).
 * Cached in memory for 10 minutes. Returns { available: false } on failure so the app keeps working.
 */

const UVA = { lat: 38.0336, lon: -78.508 };
const TTL_MS = 10 * 60 * 1000;
let cache: { at: number; body: object } | null = null;

const WMO: Record<number, string> = {
  0: "Clear",
  1: "Mostly clear",
  2: "Partly cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Fog",
  51: "Light drizzle",
  53: "Drizzle",
  55: "Heavy drizzle",
  61: "Light rain",
  63: "Rain",
  65: "Heavy rain",
  66: "Freezing rain",
  67: "Freezing rain",
  71: "Light snow",
  73: "Snow",
  75: "Heavy snow",
  80: "Rain showers",
  81: "Rain showers",
  82: "Heavy showers",
  95: "Thunderstorm",
  96: "Thunderstorm",
  99: "Thunderstorm",
};

export async function getWeatherSnapshot(): Promise<object> {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return cache.body;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${UVA.lat}&longitude=${UVA.lon}&current=temperature_2m,precipitation,weather_code&timezone=America%2FNew_York`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    const data = (await res.json()) as {
      current: { time: string; temperature_2m: number; precipitation: number; weather_code: number };
    };
    const body = {
      available: true,
      source: "open-meteo",
      precipitationMm: data.current.precipitation ?? 0,
      temperatureC: data.current.temperature_2m,
      condition: WMO[data.current.weather_code] ?? "Unknown",
      observedAt: data.current.time,
    };
    cache = { at: now, body };
    return body;
  } catch (e) {
    return { available: false, error: (e as Error).message };
  }
}
