import { readFile } from "node:fs/promises";
import { parseGames, type FootballGame } from "@/lib/gameDay";
import { validateBundle, type GameDayBundle } from "@/ai/eta/gameDayModel";

export interface GameDayConfig {
  enabled: boolean;
  games: FootballGame[];
  bundle: GameDayBundle | null;
  error: string | null;
}
export async function readGameDayConfig(env: Record<string, string | undefined>, readText: (file: string) => Promise<string> = (file) => readFile(file, "utf8")): Promise<GameDayConfig> {
  const disabled = { enabled: false, games: [], bundle: null, error: null };
  if (env.GAME_DAY_ENABLED !== "true") return disabled;
  try {
    if (!env.GAME_DAY_GAMES_PATH || !env.GAME_DAY_CANDIDATE_PATH) throw new Error("Missing configuration");
    const [scheduleText, candidateText] = await Promise.all([readText(env.GAME_DAY_GAMES_PATH), readText(env.GAME_DAY_CANDIDATE_PATH)]);
    const games = parseGames(JSON.parse(scheduleText));
    const bundle: unknown = JSON.parse(candidateText);
    if (!validateBundle(bundle) || bundle.profile.provenance !== "recorded") throw new Error("Invalid or fixture candidate");
    return { enabled: true, games, bundle, error: null };
  } catch {
    return { ...disabled, error: "Game day history unavailable or incompatible; using the standard model." };
  }
}
