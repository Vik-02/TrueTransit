import { route } from "@/lib/route";
import { epoch, gameDayDate, resolveGame, type FootballGame, type GamePhase } from "@/lib/gameDay";

/** Completed adjacent-stop traversals, exported from recorded GPS/arrival history.
 * actualSec includes normal dwell but excludes explicitly measured driver layovers.
 * Quality fields must describe ALL fixes between the two endpoints.
 */
export interface HistoricalSegment {
  routeId: string;
  vehicleId: string;
  fromStopId: string;
  toStopId: string;
  observedAt: string;
  arrivedAt: string;
  speedMps: number;
  layoverSec: number;
  maxGpsGapSec: number;
  maxOffRouteM: number;
}
export interface HistorySample extends HistoricalSegment {
  fromStop: number;
  actualSec: number;
  gameId: string | null;
  phase: GamePhase | null;
  minutesToKickoff: number;
  group: string;
}
export interface PreparedHistory {
  provenance: "recorded" | "fixture";
  source: string;
  samples: HistorySample[];
  rejected: { index: number; reason: string }[];
}

export function prepareHistory(value: unknown, games: FootballGame[]): PreparedHistory {
  const doc = value as { version: number; provenance: PreparedHistory["provenance"]; source: string; segments: HistoricalSegment[] };
  if (!doc || doc.version !== 1 || !["recorded", "fixture"].includes(doc.provenance) || typeof doc.source !== "string" || !doc.source.trim() || !Array.isArray(doc.segments)) throw new Error("Invalid history document; version, provenance, source and segments required");
  const result: PreparedHistory = { provenance: doc.provenance, source: doc.source, samples: [], rejected: [] };
  const seen = new Set<string>();
  doc.segments.forEach((r, index) => {
    try {
      if (!r || r.routeId !== "67" || typeof r.vehicleId !== "string" || !r.vehicleId.trim()) throw new Error("Expected Gold Line route 67 and vehicle ID");
      const fromStop = route.stops.findIndex((s) => s.id === r.fromStopId);
      if (fromStop < 0 || route.stops[(fromStop + 1) % route.stops.length].id !== r.toStopId) throw new Error("Unknown or nonadjacent stops; detours unsupported");
      const start = epoch(r.observedAt), end = epoch(r.arrivedAt);
      if (![r.speedMps, r.layoverSec, r.maxGpsGapSec, r.maxOffRouteM].every((x) => typeof x === "number" && Number.isFinite(x) && x >= 0) || r.speedMps > 20 || r.maxGpsGapSec > 90 || r.maxOffRouteM > 75) throw new Error("Missing or unreliable GPS quality");
      const actualSec = (end - start) / 1000 - r.layoverSec;
      if (end <= start || end - start > 3600000 || actualSec <= 0 || actualSec < route.segments[fromStop].lengthM / 20) throw new Error("Invalid travel duration");
      const key = `${r.vehicleId}:${r.observedAt}:${r.fromStopId}:${r.toStopId}`;
      if (seen.has(key)) throw new Error("Duplicate segment");
      seen.add(key);
      const active = resolveGame(games, start);
      // Keep all rows from a game date in one split, including outside impact hours.
      const day = gameDayDate(start);
      const sameDay = games.find((g) => g.home && !g.cancelled && gameDayDate(epoch(g.kickoffAt)) === day);
      result.samples.push({ ...r, fromStop, actualSec, gameId: active?.game.id ?? null, phase: active?.phase ?? null, minutesToKickoff: active?.minutesToKickoff ?? 0, group: active ? `game:${active.game.id}` : sameDay ? `game:${sameDay.id}` : `day:${day}` });
    } catch (e) { result.rejected.push({ index, reason: (e as Error).message }); }
  });
  return result;
}

/** Chronological group split; validation/test represent genuinely later days. */
export function splitHistory(samples: HistorySample[]) {
  const first = (group: string) => Math.min(...samples.filter((s) => s.group === group).map((s) => Date.parse(s.observedAt)));
  const groups = [...new Set(samples.map((s) => s.group))].sort((a, b) => first(a) - first(b));
  if (groups.length < 3) throw new Error("Need at least three independent game/day groups");
  const n = Math.max(1, Math.round(groups.length * 0.15));
  const test = new Set(groups.slice(-n));
  const validation = new Set(groups.slice(-n * 2, -n));
  const split = {
    train: samples.filter((s) => !test.has(s.group) && !validation.has(s.group)),
    validation: samples.filter((s) => validation.has(s.group)),
    test: samples.filter((s) => test.has(s.group)),
  };
  for (const [before, after] of [[split.train, split.validation], [split.validation, split.test]]) {
    if (Math.max(...before.map((s) => Date.parse(s.arrivedAt))) >= Math.min(...after.map((s) => Date.parse(s.observedAt)))) throw new Error("Overlapping group time ranges; cannot split without temporal leakage");
  }
  return split;
}
