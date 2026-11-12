/** Maintained event schedule. No game dates are guessed from weekdays. */
export interface FootballGame {
  id: string;
  name: string;
  home: boolean;
  cancelled: boolean;
  kickoffAt: string;
  endsAt: string;
  impactStartsAt: string;
  impactEndsAt: string;
  source: string;
}
export type GamePhase = "pregame" | "in-game" | "postgame";
export interface ActiveGame {
  game: FootballGame;
  phase: GamePhase;
  minutesToKickoff: number;
}

export function epoch(value: unknown): number {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error("Expected ISO timestamp with explicit timezone");
  }
  return Date.parse(value);
}

export function parseGames(value: unknown): FootballGame[] {
  if (!Array.isArray(value)) throw new Error("Expected games array");
  const ids = new Set<string>();
  const games = value.map((row) => {
    const g = row as FootballGame;
    if (!g || ![g.id, g.name, g.source].every((s) => typeof s === "string" && s.trim()) || typeof g.home !== "boolean" || typeof g.cancelled !== "boolean" || ids.has(g.id)) throw new Error("Invalid or duplicate game");
    ids.add(g.id);
    const times = [g.impactStartsAt, g.kickoffAt, g.endsAt, g.impactEndsAt].map(epoch);
    if (!times.every((t, i) => i === 0 || t > times[i - 1])) throw new Error("Game times must increase");
    return { ...g };
  });
  const active = games.filter((g) => g.home && !g.cancelled).sort((a, b) => epoch(a.impactStartsAt) - epoch(b.impactStartsAt));
  if (active.some((g, i) => i > 0 && epoch(g.impactStartsAt) < epoch(active[i - 1].impactEndsAt))) throw new Error("Overlapping game windows");
  return games;
}

export function resolveGame(games: FootballGame[], nowMs: number): ActiveGame | null {
  const game = games.find((g) => g.home && !g.cancelled && nowMs >= epoch(g.impactStartsAt) && nowMs < epoch(g.impactEndsAt));
  if (!game) return null;
  return {
    game,
    phase: nowMs < epoch(game.kickoffAt) ? "pregame" : nowMs < epoch(game.endsAt) ? "in-game" : "postgame",
    minutesToKickoff: (epoch(game.kickoffAt) - nowMs) / 60000,
  };
}

const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
export const gameDayDate = (ms: number) => localDate.format(new Date(ms));
