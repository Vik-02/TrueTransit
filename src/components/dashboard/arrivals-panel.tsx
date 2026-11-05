"use client";

import { useState } from "react";
import { AlertTriangle, BrainCircuit, Coffee, ChevronDown, Clock3, Calculator, MessageSquareWarning, TrafficCone } from "lucide-react";
import { cn } from "@/lib/utils";
import { route } from "@/lib/route";
import type { Snapshot } from "@/lib/sim/controller";
import type { EtaPrediction } from "@/ai/eta/predictor";
import { congestionLabel, formatAgo, formatClock, formatEtaMinutes, formatRange } from "@/lib/format";
import { ConfidenceMeter, DelayPill } from "@/components/bits";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export function ArrivalsPanel({ sim, stopIndex }: { sim: Snapshot; stopIndex: number }) {
  const predictions = sim.predictionsByStop[stopIndex] ?? [];
  const flagged = new Set(
    sim.activeStationary.filter((e) => e.category === "possible-extended-stop").map((e) => e.vehicleId),
  );

  if (predictions.length === 0) {
    return (
      <div className="space-y-2" aria-busy="true">
        <p className="text-sm text-muted-foreground">Waiting for the first GPS updates…</p>
        {[0, 1].map((i) => (
          <div key={i} className="h-20 animate-pulse rounded-xl bg-muted" />
        ))}
      </div>
    );
  }

  return (
    <ol className="space-y-2" aria-label={`Arrivals at ${route.stops[stopIndex].name}`}>
      {predictions.map((p, i) => (
        <ArrivalCard key={p.vehicleId} p={p} now={sim.t} primary={i === 0} extended={flagged.has(p.vehicleId)} sim={sim} />
      ))}
    </ol>
  );
}

function ArrivalCard({
  p,
  now,
  primary,
  extended,
  sim,
}: {
  p: EtaPrediction;
  now: number;
  primary: boolean;
  extended: boolean;
  sim: Snapshot;
}) {
  const [open, setOpen] = useState(false);
  const vehicle = sim.vehicles.find((v) => v.id === p.vehicleId);
  const eta = formatEtaMinutes(p.etaSec);
  const numeric = eta !== "Now";
  const contextMin = p.contextEffectSec !== null ? p.contextEffectSec / 60 : null;
  const shortName = (i: number) => route.stops[i].name.replace(/^.*@ /, "");
  const breakNote = p.boarding
    ? null
    : p.layover.currentStop !== null && p.layover.currentDepartT !== null
      ? `On a driver break at ${shortName(p.layover.currentStop)} · expected to leave ~${formatClock(p.layover.currentDepartT)}`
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
        <div className={cn("flex w-[68px] shrink-0 flex-col items-center justify-center rounded-lg", primary ? "bg-navy text-white" : "bg-navy-50 text-navy")}>
          {p.boarding ? (
            <>
              <span className="relative mb-1 flex size-2.5">
                <span className="tt-pulse absolute inset-0 rounded-full bg-orange" />
                <span className="relative size-2.5 rounded-full bg-orange" />
              </span>
              <span className="text-[12px] font-semibold">Boarding</span>
            </>
          ) : (
            <>
              <span className="text-[26px] leading-none font-semibold tracking-tight tabular-nums">{eta}</span>
              {numeric && <span className={cn("mt-0.5 text-[11px]", primary ? "text-white/70" : "text-muted-foreground")}>min</span>}
            </>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-semibold text-navy">{vehicle?.label ?? p.vehicleId}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{p.vehicleId}</span>
            <Tooltip>
              <TooltipTrigger render={<span className="ml-auto cursor-default" />}>
                <DelayPill status={p.delayStatus} delaySec={p.delaySec} />
              </TooltipTrigger>
              <TooltipContent className="max-w-64 text-left leading-snug">
                Compares this ETA with the typical trip: usual travel time between stops plus expected driver
                breaks. Typical here: {Math.round(p.typicalSec / 60)} min. Not based on the speed–distance formula.
              </TooltipContent>
            </Tooltip>
          </div>
          <div className="mt-1 text-[13px] text-foreground/80 tabular-nums">
            {p.boarding ? (
              p.layover.currentStop === p.stopIndex && p.layover.currentDepartT !== null ? (
                `At this stop on a driver break · leaves ~${formatClock(p.layover.currentDepartT)}`
              ) : (
                "At this stop now"
              )
            ) : (
              <>
                Arrives ~{formatClock(now + p.etaSec)}
                <span className="text-muted-foreground"> · range {formatRange(p.lowSec, p.highSec)}</span>
              </>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex cursor-default items-center gap-1.5" />}>
                <ConfidenceMeter level={p.confidence} />
                <span>{p.confidence[0].toUpperCase() + p.confidence.slice(1)} confidence</span>
              </TooltipTrigger>
              <TooltipContent className="max-w-60 text-left">
                {p.confidenceReasons.length ? p.confidenceReasons.join(" · ") : "Narrow historical error band and fresh GPS"}
              </TooltipContent>
            </Tooltip>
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

      {(extended || p.trafficAhead >= 0.55 || p.reportsMatched > 0 || breakNote) && (
        <div className="space-y-1 border-t bg-muted/40 px-3.5 py-2 text-xs">
          {breakNote && (
            <div className="flex items-center gap-1.5 text-foreground/80">
              <Coffee className="size-3.5 text-navy" />
              {breakNote}
            </div>
          )}
          {extended && (
            <div className="flex items-center gap-1.5 text-amber-800">
              <AlertTriangle className="size-3.5" />
              Possible extended stop: stationary longer than usual (inferred from GPS, cause unknown)
            </div>
          )}
          {p.trafficAhead >= 0.55 && (
            <div className="flex items-center gap-1.5 text-foreground/80">
              <TrafficCone className="size-3.5 text-orange" />
              {congestionLabel(p.trafficAhead)} traffic on the way to this stop
            </div>
          )}
          {p.reportsMatched > 0 && (
            <div className="flex items-center gap-1.5 text-foreground/80">
              <MessageSquareWarning className="size-3.5 text-sky-700" />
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
              <span className="font-medium text-navy">Neural network ETA</span>
              {contextMin !== null && Math.abs(contextMin) >= 0.1 && (
                <span>
                  {" "}
                  · context {contextMin > 0 ? "+" : "−"}
                  {Math.abs(contextMin).toFixed(1)} min
                </span>
              )}
            </span>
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
      {open && <ModelBreakdown p={p} nextStop={vehicle ? route.stops[vehicle.nextStop].name : "—"} />}
    </li>
  );
}

function ModelBreakdown({ p, nextStop }: { p: EtaPrediction; nextStop: string }) {
  const m = (s: number | null) => (s === null ? "—" : `${(s / 60).toFixed(1)} min`);
  const rows: [string, string, boolean][] = [
    ["Neural net (with context)", m(p.nnContextSec), p.method === "neural-net"],
    ["Neural net (no context)", m(p.nnNoContextSec), false],
    ["Speed–distance baseline", m(p.baselineSec), p.method === "baseline-fallback"],
    ["Typical (historical avg. + breaks)", m(p.typicalSec), false],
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
        <span>Next stop</span>
        <span className="truncate text-right text-foreground/80" title={nextStop}>
          {nextStop}
        </span>
        <span>Distance</span>
        <span className="text-right text-foreground/80 tabular-nums">{(p.remainingM / 1609.34).toFixed(2)} mi</span>
        <span>Traffic ahead</span>
        <span className="text-right text-foreground/80">{congestionLabel(p.trafficAhead)}</span>
      </div>
      <p className="mt-2.5 leading-relaxed text-muted-foreground">
        Model trained on synthetic simulated trips, not real UTS history. Range is the 10th–90th percentile error from
        held-out simulated runs.
      </p>
    </div>
  );
}
