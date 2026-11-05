import type { Corridor } from "./route";

/** Where a piece of context came from. Shown in the UI next to every value. */
export type DataSource = "simulated" | "google-routes" | "open-meteo" | "rider" | "demo-control";

export interface TrafficState {
  /** 0 = free flow, 1 = severe congestion. */
  congestion: Record<Corridor, number>;
  source: DataSource;
  /** Extra congestion added by the presenter's demo control (0 when off). */
  demoBoost: number;
}

export interface WeatherState {
  /** Precipitation rate, mm/h. */
  precipitationMm: number;
  temperatureC: number;
  condition: string;
  source: DataSource;
  observedAt?: string;
}

export interface CampusEventState {
  active: boolean;
  name: string;
  venue: string;
  source: DataSource;
}

export interface ContextState {
  traffic: TrafficState;
  weather: WeatherState;
  event: CampusEventState;
}

/**
 * Deterministic time-of-day congestion pattern used when no traffic API is configured.
 * A simulation assumption, not measured Charlottesville traffic.
 */
export function simulatedCongestion(corridor: Corridor, hour: number, weekend: boolean): number {
  const bump = (center: number, width: number, height: number) =>
    height * Math.exp(-((hour - center) ** 2) / (2 * width ** 2));
  const scale: Record<Corridor, number> = { emmet: 1, massie: 0.65, grounds: 0.45 };
  const base = weekend
    ? bump(13, 3, 0.25)
    : bump(8.1, 0.8, 0.5) + bump(12.2, 1, 0.2) + bump(17.1, 1, 0.55);
  return Math.min(1, 0.06 + base * scale[corridor]);
}

/** Speed multiplier due to congestion (applied to free-flow speed). */
export function congestionSpeedFactor(congestion: number): number {
  return 1 - 0.62 * Math.min(1, Math.max(0, congestion));
}

/** Speed multiplier due to rain/snow. */
export function weatherSpeedFactor(precipMm: number): number {
  return 1 - Math.min(0.22, 0.07 * Math.log1p(precipMm * 2));
}

/** Additional congestion on corridors near John Paul Jones Arena during an event. */
export function eventCongestion(corridor: Corridor, active: boolean): number {
  if (!active) return 0;
  return corridor === "massie" ? 0.45 : corridor === "emmet" ? 0.25 : 0.05;
}

export function effectiveCongestion(ctx: ContextState, corridor: Corridor): number {
  return Math.min(
    1,
    ctx.traffic.congestion[corridor] + ctx.traffic.demoBoost + eventCongestion(corridor, ctx.event.active),
  );
}

export const SOURCE_LABEL: Record<DataSource, string> = {
  simulated: "Simulated",
  "google-routes": "Google Routes",
  "open-meteo": "Open-Meteo",
  rider: "Rider reports",
  "demo-control": "Demo control",
};
