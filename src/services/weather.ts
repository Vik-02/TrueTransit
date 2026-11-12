
/**
 * Current Charlottesville weather from Open-Meteo (free, no API key).
 * Cached in memory for 10 minutes. Returns { available: false } on failure so the app keeps working.
 */

const UVA = { lat: 38.0336, lon: -78.508 };
const TTL_MS = 10 * 60 * 1000;

export interface AvailableWeatherSnapshot {
  available: true;
  source: "open-meteo";
  /** Open-Meteo precipitation accumulation for the current hour, treated as mm/h. */
  precipitationMm: number;
  temperatureC: number;
  condition: string;
  observedAt: string;
}

export interface UnavailableWeatherSnapshot {
  available: false;
  error: string;
}

export type WeatherSnapshot = AvailableWeatherSnapshot | UnavailableWeatherSnapshot;

let cache: { at: number; body: AvailableWeatherSnapshot } | null = null;
let inFlight: Promise<WeatherSnapshot> | null = null;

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseCurrentConditions(value: unknown): AvailableWeatherSnapshot {
  if (!isRecord(value) || !isRecord(value.current)) {
    throw new Error("Open-Meteo response has no current conditions");
  }

  const current = value.current;
  const observedAt = current.time;
  const temperatureC = current.temperature_2m;
  const precipitation = current.precipitation;
  const weatherCode = current.weather_code;

  if (typeof observedAt !== "string" || observedAt.trim() === "" || !Number.isFinite(Date.parse(observedAt))) {
    throw new Error("Open-Meteo response has an invalid observation time");
  }
  if (typeof temperatureC !== "number" || !Number.isFinite(temperatureC)) {
    throw new Error("Open-Meteo response has an invalid temperature");
  }
  if (precipitation !== null && (typeof precipitation !== "number" || !Number.isFinite(precipitation) || precipitation < 0)) {
    throw new Error("Open-Meteo response has invalid precipitation");
  }
  if (typeof weatherCode !== "number" || !Number.isInteger(weatherCode)) {
    throw new Error("Open-Meteo response has an invalid weather code");
  }

  return {
    available: true,
    source: "open-meteo",
    precipitationMm: precipitation ?? 0,
    temperatureC,
    condition: WMO[weatherCode] ?? "Unknown",
    observedAt,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchWeatherSnapshot(): Promise<WeatherSnapshot> {
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${UVA.lat}&longitude=${UVA.lon}&current=temperature_2m,precipitation,weather_code&timezone=America%2FNew_York`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    const body = parseCurrentConditions(await res.json());
    cache = { at: Date.now(), body };
    return body;
  } catch (error) {
    return { available: false, error: errorMessage(error) };
  }
}

export function getWeatherSnapshot(): Promise<WeatherSnapshot> {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return Promise.resolve(cache.body);
  if (inFlight) return inFlight;

  inFlight = fetchWeatherSnapshot().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
