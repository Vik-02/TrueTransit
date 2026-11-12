import { route } from "@/lib/route";
import { resolveGame, type FootballGame, type GamePhase } from "@/lib/gameDay";
import { remainingDistance } from "./baseline";
import type { PreparedHistory } from "./gameDayHistory";

export function routeFingerprint(): string {
  const text = JSON.stringify([route.path, route.stops.map((s) => [s.id, s.distanceAlongM])]);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `gold-67-${(hash >>> 0).toString(16)}`;
}

export interface GameDayProfile {
  version: 1;
  routeFingerprint: string;
  provenance: PreparedHistory["provenance"];
  source: string;
  trainedThrough: string | null;
  ordinary: { key: string; meanSec: number; days: number; count: number }[];
  delays: { key: string; extraSec: number; games: number }[];
}
export interface GameDayEstimate {
  status: "inactive" | "ready" | "insufficient-history";
  ordinarySec: number;
  delaySec: number;
  matchedGames: number;
  phase: GamePhase | null;
  eventName: string | null;
  eventSource: string | null;
}

const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", weekday: "short", hour: "2-digit" });
export function ordinaryKey(from: number, ms: number): string {
  const p = Object.fromEntries(clock.formatToParts(new Date(ms)).map((v) => [v.type, v.value]));
  return `${from}:${["Sat", "Sun"].includes(p.weekday) ? "weekend" : "weekday"}:${Math.floor(Number(p.hour) / 4)}`;
}
export const delayKey = (from: number, phase: GamePhase, minutesToKickoff: number) => `${from}:${phase}:${Math.floor(-minutesToKickoff / 60)}`;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Fit ONLY a training partition. Equal weight per day/game, not per GPS row. */
export function fitGameDayProfile(history: PreparedHistory): GameDayProfile {
  const ordinaryGroups = new Map<string, Map<string, number[]>>();
  for (const s of history.samples.filter((s) => !s.group.startsWith("game:"))) {
    const key = ordinaryKey(s.fromStop, Date.parse(s.observedAt));
    const days = ordinaryGroups.get(key) ?? new Map<string, number[]>();
    days.set(s.group, [...(days.get(s.group) ?? []), s.actualSec]);
    ordinaryGroups.set(key, days);
  }
  const ordinary = [...ordinaryGroups].map(([key, days]) => ({ key, meanSec: mean([...days.values()].map(mean)), days: days.size, count: [...days.values()].reduce((n, v) => n + v.length, 0) }));
  const gameGroups = new Map<string, Map<string, number[]>>();
  for (const s of history.samples) {
    if (!s.gameId || !s.phase) continue;
    const normal = ordinary.find((r) => r.key === ordinaryKey(s.fromStop, Date.parse(s.observedAt)) && r.days >= 3);
    if (!normal) continue;
    const key = delayKey(s.fromStop, s.phase, s.minutesToKickoff);
    const games = gameGroups.get(key) ?? new Map<string, number[]>();
    games.set(s.gameId, [...(games.get(s.gameId) ?? []), s.actualSec - normal.meanSec]);
    gameGroups.set(key, games);
  }
  return {
    version: 1, routeFingerprint: routeFingerprint(), provenance: history.provenance, source: history.source,
    trainedThrough: history.samples.length ? new Date(Math.max(...history.samples.map((s) => Date.parse(s.arrivedAt)))).toISOString() : null,
    ordinary,
    delays: [...gameGroups].map(([key, games]) => ({ key, extraSec: mean([...games.values()].map(mean)) * games.size / (games.size + 3), games: games.size })),
  };
}

export function validateProfile(value: unknown): value is GameDayProfile {
  const p = value as GameDayProfile;
  return !!p && p.version === 1 && p.routeFingerprint === routeFingerprint() && ["recorded", "fixture"].includes(p.provenance) && typeof p.source === "string" && !!p.source.trim()
    && (p.trainedThrough === null || Number.isFinite(Date.parse(p.trainedThrough)))
    && Array.isArray(p.ordinary) && p.ordinary.every((r) => typeof r.key === "string" && Number.isFinite(r.meanSec) && r.meanSec > 0 && Number.isInteger(r.days) && r.days > 0 && Number.isInteger(r.count) && r.count >= r.days)
    && Array.isArray(p.delays) && p.delays.every((r) => typeof r.key === "string" && Number.isFinite(r.extraSec) && Number.isInteger(r.games) && r.games > 0)
    && new Set(p.ordinary.map((r) => r.key)).size === p.ordinary.length && new Set(p.delays.map((r) => r.key)).size === p.delays.length;
}

/** Sum the learned per-segment profile over the remaining path. No driver rests here.
 * Conservative: require comparable ordinary history and >=2 games on the entire path.
 * A missing cell falls back to the existing predictor, never a guessed game day delay.
 */
export function estimateGameDay(profile: GameDayProfile, games: FootballGame[], s: number, targetStop: number, nowMs: number): GameDayEstimate {
  const active = resolveGame(games, nowMs);
  const out: GameDayEstimate = { status: active ? "insufficient-history" : "inactive", ordinarySec: 0, delaySec: 0, matchedGames: 0, phase: active?.phase ?? null, eventName: active?.game.name ?? null, eventSource: active?.game.source ?? null };
  if (!active || !validateProfile(profile)) return out;
  let left = remainingDistance(s, targetStop), pos = s;
  let ordinarySec = 0, delaySec = 0, minGames = Infinity;
  for (let guard = 0; left > 0.1 && guard < route.segments.length + 2; guard++) {
    const seg = route.segmentAt(pos);
    const take = Math.min(left, Math.max(0.01, seg.lengthM - route.forwardDistance(seg.startM, pos)));
    const normal = profile.ordinary.find((r) => r.key === ordinaryKey(seg.index, nowMs) && r.days >= 3);
    const delay = profile.delays.find((r) => r.key === delayKey(seg.index, active.phase, active.minutesToKickoff) && r.games >= 2);
    if (!normal || !delay) return out;
    const fraction = take / seg.lengthM;
    ordinarySec += normal.meanSec * fraction;
    delaySec += delay.extraSec * fraction;
    minGames = Math.min(minGames, delay.games);
    left -= take;
    pos = route.wrap(pos + take + 0.001);
  }
  return { ...out, status: "ready", ordinarySec, delaySec: Math.max(-ordinarySec, delaySec), matchedGames: minGames };
}
