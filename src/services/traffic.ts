import { route, type Corridor } from "@/lib/route";

/**
 * OPTIONAL traffic context from the Google Maps Routes API.
 *
 * For each corridor we request a traffic-aware driving time between two Gold Line
 * stops and compare it with the no-traffic ("static") time. The ratio becomes a
 * 0..1 congestion index used as a MODEL INPUT. It is not shuttle GPS, and the
 * driving route Google picks is never drawn on the map or used as the shuttle route.
 *
 * Requires GOOGLE_MAPS_API_KEY (server-side only). Cached for 5 minutes = at most
 * 3 requests per 5 minutes per server instance (~860/day).
 */

const TTL_MS = 5 * 60 * 1000;
let cache: { at: number; body: object } | null = null;

const stopIdx = (needle: string) => route.stops.findIndex((s) => s.name.includes(needle));

const PROBES: { corridor: Corridor; from: number; to: number }[] = [
  { corridor: "emmet", from: stopIdx("Goodwin Bridge (Southbound)"), to: stopIdx("Contemplative Commons") },
  { corridor: "massie", from: stopIdx("JPJ (West Entrance)"), to: stopIdx("Copeley") },
  { corridor: "grounds", from: stopIdx("McCormick Rd Dorms"), to: stopIdx("Gooch/Dillard") },
];

const seconds = (d: string | undefined) => (d ? parseFloat(d.replace("s", "")) : NaN);

async function probe(key: string, from: number, to: number): Promise<number> {
  const a = route.stops[from];
  const b = route.stops[to];
  const res = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    signal: AbortSignal.timeout(6000),
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": "routes.duration,routes.staticDuration",
    },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: a.lat, longitude: a.lon } } },
      destination: { location: { latLng: { latitude: b.lat, longitude: b.lon } } },
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE",
    }),
  });
  if (!res.ok) throw new Error(`Routes API HTTP ${res.status}`);
  const data = (await res.json()) as { routes?: { duration?: string; staticDuration?: string }[] };
  const r = data.routes?.[0];
  const ratio = seconds(r?.duration) / seconds(r?.staticDuration);
  if (!Number.isFinite(ratio)) throw new Error("Routes API returned no duration");
  // ratio 1.0 = free flow; 1.8+ = severe.
  return Math.min(1, Math.max(0, (ratio - 1) / 0.8));
}

export async function getTrafficSnapshot(): Promise<object> {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) return { available: false, configured: false };
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return cache.body;
  try {
    const values = await Promise.all(PROBES.map((p) => probe(key, p.from, p.to)));
    const congestion = Object.fromEntries(PROBES.map((p, i) => [p.corridor, +values[i].toFixed(3)]));
    const body = { available: true, configured: true, source: "google-routes", congestion, fetchedAt: new Date(now).toISOString() };
    cache = { at: now, body };
    return body;
  } catch (e) {
    return { available: false, configured: true, error: (e as Error).message };
  }
}
