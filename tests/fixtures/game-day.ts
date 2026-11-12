import { route } from "@/lib/route";
import { parseGames } from "@/lib/gameDay";
import { prepareHistory } from "@/ai/eta/gameDayHistory";

export const games = [24, 31].map((day, i) => ({
  id: `game-${i}`, name: "Fixture game", home: true, cancelled: false,
  kickoffAt: `2026-10-${day}T20:00:00Z`, endsAt: `2026-10-${day}T23:00:00Z`,
  impactStartsAt: `2026-10-${day}T17:00:00Z`, impactEndsAt: `2026-11-${i ? "01" : "01"}T02:00:00Z`,
  source: "Fixture schedule",
}));
// End the first window on its own date, avoiding an overlap with the second game.
games[0].impactEndsAt = "2026-10-25T02:00:00Z";
export const futureGame = { ...games[0], id: "future", kickoffAt: "2026-11-07T20:00:00Z", endsAt: "2026-11-07T23:00:00Z", impactStartsAt: "2026-11-07T17:00:00Z", impactEndsAt: "2026-11-08T02:00:00Z" };

export function historyFixture() {
  const rows = [];
  for (const day of [3, 10, 17, 24, 31]) {
    const game = day >= 24;
    for (const stop of route.stops) {
      const start = Date.parse(`2026-10-${String(day).padStart(2, "0")}T19:00:00Z`);
      rows.push({ routeId: "67", vehicleId: `fixture-${day}`, fromStopId: stop.id,
        toStopId: route.stops[(stop.index + 1) % route.stops.length].id,
        observedAt: new Date(start).toISOString(), arrivedAt: new Date(start + (game ? 200 : 100) * 1000).toISOString(),
        speedMps: 5, layoverSec: 0, maxGpsGapSec: 10, maxOffRouteM: 10 });
    }
  }
  return prepareHistory({ version: 1, provenance: "fixture", source: "Hand-authored fixtures; not measured bus history", segments: rows }, parseGames(games));
}
