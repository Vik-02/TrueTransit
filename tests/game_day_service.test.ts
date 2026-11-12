import { describe, expect, it, vi } from "vitest";
import { readGameDayConfig } from "@/services/gameDay";
import { fitGameDayProfile } from "@/ai/eta/gameDayBaseline";
import { futureGame, historyFixture } from "./fixtures/game-day";

const profile = fitGameDayProfile(historyFixture());
const env = { GAME_DAY_ENABLED: "true", GAME_DAY_GAMES_PATH: "games.json", GAME_DAY_CANDIDATE_PATH: "candidate.json" };
const read = (provenance = "recorded") => vi.fn(async (file: string) => JSON.stringify(file === "games.json" ? [futureGame] : { version: 1, profile: { ...profile, provenance }, model: null }));
describe("game day configuration", () => {
  it("does not read or replace any weights when disabled", async () => {
    const reader = read();
    expect(await readGameDayConfig({}, reader)).toMatchObject({ enabled: false, bundle: null });
    expect(reader).not.toHaveBeenCalled();
  });
  it("loads only an explicitly enabled recorded candidate and a validated schedule", async () => {
    const config = await readGameDayConfig(env, read());
    expect(config).toMatchObject({ enabled: true, bundle: { profile: { provenance: "recorded" } } });
    expect(config.games).toHaveLength(1);
  });
  it("rejects fixture candidates, missing files and incompatible artifacts", async () => {
    expect(await readGameDayConfig(env, read("fixture"))).toMatchObject({ enabled: false, bundle: null });
    expect(await readGameDayConfig(env, async () => "{}")).toMatchObject({ enabled: false, bundle: null });
    const failed = await readGameDayConfig(env, async () => { throw new Error("private/server/path"); });
    expect(failed.enabled).toBe(false);
    expect(failed.error).not.toContain("private/server/path");
    expect((await readGameDayConfig({ GAME_DAY_ENABLED: "true" }, read())).enabled).toBe(false);
  });
});
