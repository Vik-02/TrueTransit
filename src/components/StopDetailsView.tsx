"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, BrainCircuit, Calculator, ChevronDown, Clock3, Coffee, MessageSquareWarning, TrafficCone } from "lucide-react";
import { cn } from "@/lib/utils";
import { route } from "@/lib/route";
import type { CorrectedEta } from "@/ai/etaEngine";
import { congestionLabel, formatAgo, formatClock, formatRange } from "@/lib/format";
import { ConfidenceMeter } from "@/components/bits";

/**
 * UTS stop details view (Issue #3): AI-corrected arrivals for one stop, with live
 * countdowns and status badges ("Driver Break Active", "Delayed +6m", "On time").
 *
 * Countdowns tick locally every second between data updates, at `clockRate` service
 * seconds per real second (the simulation speed; 0 when paused), and reset whenever
 * new ETAs arrive.
 */

export function formatCountdown(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 30) return "Now";
  if (s < 10 * 60) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

const shortName = (i: number) => route.stops[i].name.replace(/^.*@ /, "");

/** Service seconds elapsed since `resetKey` last changed, ticking every second at `rate`. */
function useElapsed(resetKey: unknown, rate: number): number {
  const [state, setState] = useState({ key: resetKey, elapsed: 0 });
  // New data: restart the countdown from the fresh ETAs (state reset during render).
  if (state.key !== resetKey) setState({ key: resetKey, elapsed: 0 });
  useEffect(() => {
    if (rate <= 0) return;
    const id = setInterval(() => setState((s) => ({ ...s, elapsed: s.elapsed + rate })), 1000);
    return () => clearInterval(id);
  }, [rate]);
  return state.key === resetKey ? state.elapsed : 0;
}

export interface StopDetailsViewProps {
  stopIndex: number;
  /** AI-corrected ETAs for this stop (any order). */
  etas: CorrectedEta[];
  /** Service clock (s after midnight) when `etas` were computed. */
  asOf: number;
  /** Service seconds per real second for the local countdown; 0 = paused. */
  clockRate?: number;
  vehicleLabels?: Record<string, string>;
  /** Vehicles flagged with a possible extended stop (from detection). */
  extendedVehicleIds?: string[];
  dataSource?: "simulated" | "live";
}

export function StopDetailsView({
  stopIndex,
  etas,
  asOf,
  clockRate = 1,
  vehicleLabels = {},
  extendedVehicleIds = [],
  dataSource = "simulated",
}: StopDetailsViewProps) {
  const stop = route.stops[stopIndex];
  const elapsed = useElapsed(etas, clockRate);
  const sorted = [...etas].sort((a, b) => a.etaSec - b.etaSec);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h3 className="text-[15px] font-semibold text-navy">{stop.name}</h3>
        <span
          className={cn(
            "inline-flex h-5 items-center gap-1 rounded-full border px-1.5 text-[10px] font-medium",
            dataSource === "live" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-border bg-muted text-muted-foreground",
          )}
        >
          {dataSource === "live" && <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />}
          {dataSource === "live" ? "Live TransLoc feed" : "Simulated shuttles"}
        </span>
      </div>

      {sorted.length === 0 ? (
        <div className="space-y-2" aria-busy="true">
          <p className="text-sm text-muted-foreground">Waiting for the first GPS updates…</p>
          {[0, 1].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
      ) : (
        <ol className="space-y-2" aria-label={`Arrivals at ${stop.name}`}>
          {sorted.map((p, i) => (
            <ArrivalCard
              key={p.vehicleId}
              p={p}
              remainingSec={p.boarding ? 0 : Math.max(0, p.etaSec - elapsed)}
              now={asOf + elapsed}
              primary={i === 0}
              label={vehicleLabels[p.vehicleId]}
              extended={extendedVehicleIds.includes(p.vehicleId)}
            />
          ))}
        </ol>
      )}
    </div>
  );
}

function StatusBadges({ p }: { p: CorrectedEta }) {
  // At the stop: only a driver break is worth a badge (delay no longer applies).
  const items = p.boarding ? p.badges.filter((b) => b === "Driver Break Active") : p.badges;
  if (items.length === 0 && !p.boarding) {
    return <Badge tone="ok">On time</Badge>;
  }
  return (
    <>
      {items.map((b) => (
        <Badge key={b} tone={b === "Driver Break Active" ? "break" : "late"}>
          {b === "Driver Break Active" && <Coffee className="size-3" aria-hidden />}
          {b}
        </Badge>
      ))}
    </>
  );
}

function Badge({ tone, children }: { tone: "ok" | "late" | "break"; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-full border px-2 text-[11px] font-medium whitespace-nowrap",
        tone === "ok" && "border-emerald-200 bg-emerald-50 text-emerald-800",
        tone === "late" && "border-red-200 bg-red-50 text-red-800",
        tone === "break" && "border-navy/20 bg-navy-50 text-navy",
      )}
    >
      {children}
    </span>
  );
}

function ArrivalCard({
  p,
  remainingSec,
  now,
  primary,
  label,
  extended,
}: {
  p: CorrectedEta;
  remainingSec: number;
  now: number;
  primary: boolean;
  label?: string;
  extended: boolean;
}) {
  const [open, setOpen] = useState(false);
  const countdown = formatCountdown(remainingSec);
  const contextMin = p.contextEffectSec !== null ? p.contextEffectSec / 60 : null;
  const brk = p.driverBreak;
  const breakNote = p.boarding
    ? null
    : brk.active && brk.stopIndex !== null && brk.expectedDepartT !== null
      ? `On a driver break at ${route.stops[brk.stopIndex].name.replace(/^.*@ /, "")} · leaves ~${formatClock(brk.expectedDepartT)}${brk.overdue ? " (overdue)" : ""}`
      : p.layover.ahead.length
        ? `Includes a driver break at ${p.layover.ahead.map((l) => `${shortName(l.stop)} (leaves ~${formatClock(l.departT)})`).join(" and ")}`
        : null;

  return (
    <li
      className={cn(
        "overflow-hidden rounded-xl border bg-white transition-shadow",
        primary ? "border-navy/15 shadow-[0_1px_0_rgb(0_0_0/0.02),0_8px_24px_-12px_rgb(35_45_75/0.25)]" : "",
      )}
    >
      <div className="flex gap-3 p-3.5">
        <div
          className={cn("flex w-[76px] shrink-0 flex-col items-center justify-center rounded-lg py-1", primary ? "bg-navy text-white" : "bg-navy-50 text-navy")}
          aria-live={primary ? "polite" : undefined}
        >
          {p.boarding ? (
            <>
              <span className="relative mb-1 flex size-2.5">
                <span className="tt-pulse absolute inset-0 rounded-full bg-orange" />
                <span className="relative size-2.5 rounded-full bg-orange" />
              </span>
              <span className="text-[12px] font-semibold">Boarding</span>
            </>
          ) : (
            <span className="text-center text-[20px] leading-tight font-semibold tracking-tight tabular-nums">{countdown}</span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-semibold text-navy">{label ?? p.vehicleId}</span>
            {label && <span className="text-xs text-muted-foreground tabular-nums">{p.vehicleId}</span>}
            <span className="ml-auto flex flex-wrap gap-1">
              <StatusBadges p={p} />
            </span>
          </div>
          <div className="mt-1 text-[13px] text-foreground/80 tabular-nums">
            {p.boarding ? (
              brk.active && brk.stopIndex === p.stopIndex && brk.expectedDepartT !== null ? (
                `At this stop on a driver break · leaves ~${formatClock(brk.expectedDepartT)}`
              ) : (
                "At this stop now"
              )
            ) : (
              <>
                Arrives ~{formatClock(now + remainingSec)}
                <span className="text-muted-foreground"> · range {formatRange(p.lowSec, p.highSec)}</span>
              </>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5" title={p.confidenceReasons.join(" · ") || "Narrow historical error band and fresh GPS"}>
              <ConfidenceMeter level={p.confidence} />
              {p.confidence[0].toUpperCase() + p.confidence.slice(1)} confidence
            </span>
            {!p.boarding && (
              <span>
                {p.stopsAway} {p.stopsAway === 1 ? "stop" : "stops"} away
              </span>
            )}
            <span className="inline-flex items-center gap-1">
              <Clock3 className="size-3" />
              GPS {formatAgo(p.freshnessSec)}
            </span>
          </div>
        </div>
      </div>

      {(extended || p.trafficAhead >= 0.55 || p.reportsMatched > 0 || breakNote || p.gameDay) && (
        <div className="space-y-1 border-t bg-muted/40 px-3.5 py-2 text-xs">
          {p.gameDay && (
            <p className="text-foreground/80">
              {p.gameDay.applied
                ? `Expected game day adjustment: ${p.gameDay.delaySec >= 0 ? "+" : ""}${(p.gameDay.delaySec / 60).toFixed(1)} min from ${p.gameDay.matchedGames} comparable games; an estimate, not a measured delay.${p.gameDay.provenance === "fixture" ? " Fixture data, not measured history." : ""}`
                : "Insufficient comparable game day history; using the standard model."}
            </p>
          )}
          {breakNote && (
            <div className="flex items-center gap-1.5 text-foreground/80">
              <Coffee className="size-3.5 shrink-0 text-navy" />
              <span>{breakNote}</span>
            </div>
          )}
          {extended && (
            <div className="flex items-center gap-1.5 text-amber-800">
              <AlertTriangle className="size-3.5 shrink-0" />
              Possible extended stop: stationary longer than usual (inferred from GPS, cause unknown)
            </div>
          )}
          {p.trafficAhead >= 0.55 && (
            <div className="flex items-center gap-1.5 text-foreground/80">
              <TrafficCone className="size-3.5 shrink-0 text-orange" />
              {congestionLabel(p.trafficAhead)} traffic on the way to this stop
            </div>
          )}
          {p.reportsMatched > 0 && (
            <div className="flex items-center gap-1.5 text-foreground/80">
              <MessageSquareWarning className="size-3.5 shrink-0 text-sky-700" />
              {p.reportsMatched} recent rider {p.reportsMatched === 1 ? "report" : "reports"} factored into this estimate
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 border-t px-3.5 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-navy focus-visible:bg-muted/50 focus-visible:outline-none"
      >
        {p.method === "neural-net" ? (
          <>
            <BrainCircuit className="size-3.5 text-orange" />
            <span>
              <span className="font-medium text-navy">AI-corrected ETA</span>
              {p.breakCompensationSec > 0 && <span> · incl. {Math.round(p.breakCompensationSec / 60)} min driver break</span>}
              {contextMin !== null && Math.abs(contextMin) >= 0.1 && (
                <span>
                  {" "}
                  · context {contextMin > 0 ? "+" : "−"}
                  {Math.abs(contextMin).toFixed(1)} min
                </span>
              )}
            </span>
          </>
        ) : p.method === "game-day-history" ? (
          <>
            <Calculator className="size-3.5 text-navy" />
            <span className="font-medium text-navy">Historical game day estimate</span>
          </>
        ) : (
          <>
            <Calculator className="size-3.5 text-amber-700" />
            <span>
              <span className="font-medium text-amber-800">Fallback formula</span> · {p.fallbackReason}
            </span>
          </>
        )}
        <ChevronDown className={cn("ml-auto size-3.5 transition-transform", open && "rotate-180")} />
      </button>
      {open && <ModelBreakdown p={p} />}
    </li>
  );
}

function ModelBreakdown({ p }: { p: CorrectedEta }) {
  const m = (s: number | null) => (s === null ? "—" : `${(s / 60).toFixed(1)} min`);
  const rows: [string, string, boolean][] = [
    ["Neural net (with context)", m(p.nnContextSec), p.method === "neural-net"],
    ["Neural net (no context)", m(p.nnNoContextSec), false],
    ["Speed–distance baseline", m(p.baselineSec), p.method === "baseline-fallback"],
    ["Typical (historical avg. + breaks)", m(p.typicalSec), false],
    ["Driver break time included", m(p.breakCompensationSec), false],
    ...(p.gameDay?.applied ? [["Game day baseline + breaks", m(p.gameDay.adjustedBaselineSec), p.method === "game-day-history"] as [string, string, boolean]] : []),
  ];
  return (
    <div className="border-t bg-muted/30 px-3.5 py-3 text-xs">
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 tabular-nums">
        {rows.map(([k, v, shown]) => (
          <div key={k} className="contents">
            <dt className={cn("text-muted-foreground", shown && "font-medium text-navy")}>
              {k}
              {shown && <span className="ml-1.5 rounded bg-orange-50 px-1 py-px text-[10px] text-orange-600">shown</span>}
            </dt>
            <dd className={cn("text-right", shown && "font-semibold text-navy")}>{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1 border-t pt-2.5 text-muted-foreground">
        <span>Distance</span>
        <span className="text-right text-foreground/80 tabular-nums">{(p.remainingM / 1609.34).toFixed(2)} mi</span>
        <span>Traffic ahead</span>
        <span className="text-right text-foreground/80">{congestionLabel(p.trafficAhead)}</span>
      </div>
      <p className="mt-2.5 leading-relaxed text-muted-foreground">
        {p.gameDay?.applied
          ? `Historical source: ${p.gameDay.trainingSource}. ${p.gameDay.modelUsed ? "Experimental correction model; range comes from validation segment errors." : "Range is a conservative heuristic and has not been calibrated on game day arrivals."}`
          : "Model trained on synthetic simulated trips, not real UTS history. Range is the 10th–90th percentile error from held-out simulated runs."}
      </p>
    </div>
  );
}

export interface StopListProps {
  /** AI-corrected ETAs per stop index. */
  etasByStop: CorrectedEta[][];
  selectedStop: number;
  onSelectStop: (stopIndex: number) => void;
}

/** Every Gold Line stop with its next arrival; clicking one selects it. */
export function StopList({ etasByStop, selectedStop, onSelectStop }: StopListProps) {
  return (
    <ul className="divide-y overflow-hidden rounded-xl border bg-white" aria-label="Gold Line stops">
      {route.stops.map((s) => {
        const next = [...(etasByStop[s.index] ?? [])].sort((a, b) => a.etaSec - b.etaSec)[0];
        const selected = s.index === selectedStop;
        const onBreak = next?.driverBreak.active ?? false;
        return (
          <li key={s.id}>
            <button
              type="button"
              onClick={() => onSelectStop(s.index)}
              aria-current={selected ? "true" : undefined}
              className={cn(
                "flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none",
                selected && "bg-navy-50",
              )}
            >
              <span className="w-5 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">{s.index + 1}</span>
              <span className={cn("min-w-0 flex-1 truncate", selected ? "font-semibold text-navy" : "text-foreground/90")}>{s.name}</span>
              {onBreak && (
                <span role="img" aria-label="Driver Break Active" className="shrink-0">
                  <Coffee className="size-3.5 text-navy" aria-hidden />
                </span>
              )}
              <span className="shrink-0 text-xs font-medium text-navy tabular-nums">
                {next ? (next.boarding ? "Boarding" : next.etaSec < 30 ? "Now" : `${Math.max(1, Math.round(next.etaSec / 60))} min`) : "—"}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
