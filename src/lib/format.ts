import { DAY_NAMES, formatClock } from "./sim/engine";

export { formatClock };

/** Minutes for display: avoids false precision ("Now", "<1", whole minutes). */
export function formatEtaMinutes(sec: number): string {
  if (sec < 30) return "Now";
  if (sec < 60) return "<1";
  return String(Math.round(sec / 60));
}

export function formatRange(lowSec: number, highSec: number): string {
  const lo = Math.max(0, Math.floor(lowSec / 60));
  const hi = Math.max(lo + 1, Math.ceil(highSec / 60));
  return `${lo}–${hi} min`;
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m}m ${String(r).padStart(2, "0")}s` : `${m}m`;
}

export function formatAgo(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  return `${Math.floor(s / 60)}m ago`;
}

export function shortDay(dayOfWeek: number) {
  return DAY_NAMES[dayOfWeek].slice(0, 3);
}

export function pct(x: number, digits = 0) {
  return `${(x * 100).toFixed(digits)}%`;
}

export function cToF(c: number) {
  return Math.round((c * 9) / 5 + 32);
}

export function congestionLabel(c: number): "Light" | "Moderate" | "Heavy" | "Severe" {
  if (c < 0.3) return "Light";
  if (c < 0.55) return "Moderate";
  if (c < 0.8) return "Heavy";
  return "Severe";
}
