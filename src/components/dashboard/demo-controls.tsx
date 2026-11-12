"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ChevronDown, CloudRain, Pause, Play, RotateCcw, SlidersHorizontal, TrafficCone, CalendarDays, OctagonPause, BrainCircuit } from "lucide-react";
import { cn } from "@/lib/utils";
import { route } from "@/lib/route";
import { getController } from "@/lib/sim/store";
import type { Snapshot, WeatherMode } from "@/lib/sim/controller";
import { Switch } from "@/components/ui/switch";

const SPEEDS = [1, 5, 15];

export function DemoControls({ sim, selectedStop, className, defaultOpen = true }: { sim: Snapshot; selectedStop: number; className?: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const c = getController();
  const liveWeatherOk = sim.liveWeather?.available;
  const googleOk = sim.googleTraffic?.available;

  return (
    <section className={cn("w-full rounded-xl border bg-white/95 shadow-sm backdrop-blur", className)} aria-label="Demo controls">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40 rounded-xl"
      >
        <SlidersHorizontal className="size-4 text-navy" />
        <span className="text-sm font-semibold text-navy">Demo controls</span>
        <span className="text-[11px] text-muted-foreground">for presenters</span>
        <ChevronDown className={cn("ml-auto size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className="space-y-3 border-t px-3.5 pt-3 pb-3.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => c.setRunning(!sim.running)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-navy px-3 text-xs font-medium text-white transition-colors hover:bg-navy-600 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              {sim.running ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
              {sim.running ? "Pause" : "Resume"}
            </button>
            <Segmented
              label="Simulation speed"
              value={String(sim.speed)}
              options={SPEEDS.map((s) => ({ value: String(s), label: `${s}×` }))}
              onChange={(v) => c.setSpeed(Number(v))}
            />
            <button
              type="button"
              onClick={() => {
                c.reset();
                toast("Simulation reset", { description: "Restarted at the current time with default conditions." });
              }}
              className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium text-navy transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <RotateCcw className="size-3.5" />
              Reset
            </button>
          </div>

          <ToggleRow
            icon={<TrafficCone className="size-4 text-orange" />}
            label="Traffic congestion"
            hint="Adds heavy congestion on all corridors"
            checked={sim.congestionBoost}
            onChange={(v) => c.setCongestion(v)}
          />
          <ToggleRow
            icon={<CalendarDays className="size-4 text-navy" />}
            label="JPJ Arena event"
            hint="Event traffic on Massie Rd & Emmet St"
            checked={sim.eventActive}
            onChange={(v) => c.setEvent(v)}
          />

          <div className="flex items-center gap-2.5">
            <CloudRain className="size-4 text-sky-700" />
            <span className="text-[13px] text-foreground/90">Weather</span>
            <Segmented
              className="ml-auto"
              label="Weather"
              value={sim.weatherMode}
              options={[
                { value: "clear", label: "Clear" },
                { value: "rain", label: "Rain" },
                { value: "live", label: "Live", disabled: !liveWeatherOk, title: liveWeatherOk ? "Current Charlottesville weather from Open-Meteo" : "Open-Meteo unreachable" },
              ]}
              onChange={(v) => c.setWeatherMode(v as WeatherMode)}
            />
          </div>
          {sim.weatherMode === "live" && (
            <p className="pl-6 text-[11px] leading-snug text-muted-foreground" role="status">
              {liveWeatherOk
                ? `Open-Meteo · observed ${sim.liveWeather?.observedAt} (Charlottesville local time)`
                : "Live weather unavailable; using simulated fallback and retrying automatically."}
            </p>
          )}

          {googleOk && (
            <div className="flex items-center gap-2.5">
              <TrafficCone className="size-4 text-muted-foreground" />
              <span className="text-[13px] text-foreground/90">Traffic source</span>
              <Segmented
                className="ml-auto"
                label="Traffic source"
                value={sim.trafficMode}
                options={[
                  { value: "simulated", label: "Simulated" },
                  { value: "google", label: "Google" },
                ]}
                onChange={(v) => c.setTrafficMode(v as "simulated" | "google")}
              />
            </div>
          )}

          <ToggleRow
            icon={<BrainCircuit className="size-4 text-orange" />}
            label="Neural network ETAs"
            hint="Off = fallback speed–distance formula"
            checked={sim.useNeuralNet}
            onChange={(v) => c.setUseNeuralNet(v)}
          />

          <button
            type="button"
            onClick={() => {
              const id = c.triggerExtendedStop(selectedStop);
              toast(`${id} will hold at its next stop`, {
                description: `Approaching ${route.stops[selectedStop].name}. Detection flags it after 2.5 min stationary. Try 5× or 15× speed.`,
              });
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <OctagonPause className="size-3.5" />
            Trigger extended stop
          </button>
          <p className="-mt-1.5 text-[11px] text-muted-foreground">Holds the next bus due at your selected stop for 7 min.</p>
          {sim.pendingHolds.length > 0 && (
            <p className="text-[11px] text-muted-foreground">Hold queued for {sim.pendingHolds.join(", ")}: it will stop at its next stop.</p>
          )}
        </div>
      )}
    </section>
  );
}

function ToggleRow({ icon, label, hint, checked, onChange }: { icon: React.ReactNode; label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5">
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] text-foreground/90">{label}</span>
        <span className="block text-[11px] text-muted-foreground">{hint}</span>
      </span>
      <Switch checked={checked} onCheckedChange={(v) => onChange(Boolean(v))} aria-label={label} />
    </label>
  );
}

function Segmented({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: string;
  options: { value: string; label: string; disabled?: boolean; title?: string }[];
  onChange: (v: string) => void;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("inline-flex h-8 rounded-lg bg-muted p-0.5", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={o.disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40",
            value === o.value ? "bg-white text-navy shadow-sm" : "text-muted-foreground hover:text-navy",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
