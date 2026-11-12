"use client";

import { CalendarDays, CloudRain, Sun, TrafficCone, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { CORRIDORS } from "@/lib/route";
import { effectiveCongestion } from "@/lib/context";
import { REPORT_TTL_SEC } from "@/lib/reports";
import type { Snapshot } from "@/lib/sim/controller";
import { cToF, congestionLabel } from "@/lib/format";
import { SourceTag } from "@/components/bits";

export function ConditionsPanel({ sim }: { sim: Snapshot }) {
  const { ctx } = sim;
  const recentReports = sim.reports.filter(
    (r) => r.sessionId === sim.sessionId && sim.t - r.simT >= 0 && sim.t - r.simT <= REPORT_TTL_SEC,
  );
  const raining = ctx.weather.precipitationMm > 0.1;
  const liveWeatherUnavailable = sim.weatherMode === "live" && ctx.weather.source !== "open-meteo";
  const weatherDetail = liveWeatherUnavailable
    ? "Live weather unavailable; showing simulated fallback."
    : ctx.weather.source === "open-meteo" && ctx.weather.observedAt
      ? `Observed ${ctx.weather.observedAt} (Charlottesville local time).`
      : undefined;

  return (
    <div className="divide-y rounded-xl border bg-white">
      <div className="p-3.5">
        <div className="mb-2.5 flex items-center gap-2">
          <TrafficCone className="size-4 text-orange" />
          <span className="text-sm font-medium text-navy">Traffic near the route</span>
          <span className="ml-auto flex gap-1">
            <SourceTag source={ctx.traffic.source} />
            {ctx.traffic.demoBoost > 0 && <SourceTag source="demo-control" />}
          </span>
        </div>
        <ul className="space-y-2">
          {CORRIDORS.map((c) => {
            const v = effectiveCongestion(ctx, c.id);
            return (
              <li key={c.id} className="grid grid-cols-[1fr_88px_64px] items-center gap-2 text-xs">
                <span className="truncate text-foreground/80" title={c.description}>
                  {c.label}
                </span>
                <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <span
                    className={cn(
                      "block h-full rounded-full transition-[width] duration-500",
                      v < 0.3 ? "bg-emerald-500" : v < 0.55 ? "bg-amber-400" : v < 0.8 ? "bg-orange" : "bg-red-600",
                    )}
                    style={{ width: `${Math.max(4, v * 100)}%` }}
                  />
                </span>
                <span className="text-right text-muted-foreground">{congestionLabel(v)}</span>
              </li>
            );
          })}
        </ul>
        {ctx.traffic.source === "google-routes" && (
          <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
            Road travel-time ratios from Google Routes on nearby streets. Context only, not shuttle GPS.
          </p>
        )}
      </div>

      <Row
        icon={raining ? <CloudRain className="size-4 text-sky-700" /> : <Sun className="size-4 text-amber-500" />}
        title="Weather"
        value={`${ctx.weather.condition} · ${cToF(ctx.weather.temperatureC)}°F${raining ? ` · ${ctx.weather.precipitationMm.toFixed(1)} mm/h` : ""}`}
        tag={<SourceTag source={ctx.weather.source} />}
        detail={weatherDetail}
      />
      <Row
        icon={<CalendarDays className="size-4 text-navy" />}
        title="Campus events"
        value={ctx.event.active ? `${ctx.event.name}, ${ctx.event.venue}` : "No events affecting the route"}
        tag={<SourceTag source={ctx.event.active ? "demo-control" : "simulated"} />}
      />
      <Row
        icon={<CalendarDays className="size-4 text-navy" />}
        title="Football game day"
        value={sim.football?.enabled
          ? sim.football.eventName ? `${sim.football.eventName} · ${sim.football.phase === "pregame" ? "Pregame" : sim.football.phase === "in-game" ? "In game" : "Postgame"}` : "No game in the configured impact windows"
          : "Game day estimates are off"}
        tag={<span className="text-[10px] text-muted-foreground">{sim.football?.enabled ? "Historical estimate" : "Standard model"}</span>}
        detail={sim.football?.unsupportedVehicles
          ? `${sim.football.unsupportedVehicles} Gold Line buses off the supported route; arrival estimates unavailable.`
          : sim.football?.error ?? (sim.football?.enabled
            ? `${sim.football.source ?? "Maintained game schedule"}. ${sim.football.provenance === "fixture" ? "Fixture data, not measured history." : "Based on recorded trips where comparable history exists."} Applies to live Gold Line buses only.`
            : "Requires recorded Gold Line game day history and an enabled candidate.")}
      />
      <Row
        icon={<Users className="size-4 text-sky-700" />}
        title="Rider reports"
        value={
          recentReports.length
            ? `${recentReports.length} in the last 20 min, used as a model input`
            : "None in the last 20 min"
        }
        tag={<SourceTag source="rider" />}
      />
    </div>
  );
}

function Row({
  icon,
  title,
  value,
  tag,
  detail,
}: {
  icon: React.ReactNode;
  title: string;
  value: string;
  tag: React.ReactNode;
  detail?: string;
}) {
  return (
    <div className="flex items-start gap-2.5 p-3.5">
      <span className="mt-0.5">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-navy">{title}</div>
        <div className="mt-0.5 text-xs text-muted-foreground">{value}</div>
        {detail && <div className="mt-1 text-[11px] leading-snug text-muted-foreground">{detail}</div>}
      </div>
      {tag}
    </div>
  );
}
