"use client";

import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { ExternalLink, MapPin } from "lucide-react";
import { cn } from "@/lib/utils";
import { route } from "@/lib/route";
import { useSim } from "@/lib/sim/store";
import type { Snapshot } from "@/lib/sim/controller";
import { DAY_NAMES } from "@/lib/sim/engine";
import { formatClock } from "@/lib/format";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SectionTitle } from "@/components/bits";
import { StopDetailsView, StopList } from "@/components/StopDetailsView";
import { ConditionsPanel } from "./conditions-panel";
import { AlertsPanel } from "./alerts-panel";
import { DemoControls } from "./demo-controls";
import { ReportDialog } from "./report-dialog";

const MapView = dynamic(() => import("./map-view"), {
  ssr: false,
  loading: () => <MapSkeleton />,
});

/** Emmet St @ Central Grounds Garage: a central, busy default. */
const DEFAULT_STOP = route.stops.findIndex((s) => s.name.includes("Central Grounds Garage"));

/** Official UTS live tracker for the Gold Line (TransLoc / Ride Systems), embedded as-is. */
const TRANSLOC_URL = "https://uva.transloc.com/routes/67/stops";

const STOP_ITEMS = route.stops.map((s) => ({ value: String(s.index), label: s.name }));

export function Dashboard() {
  const sim = useSim();
  const [selectedStop, setSelectedStop] = useState(DEFAULT_STOP);
  const [mapMode, setMapMode] = useState<"sim" | "live">("sim");
  const stop = route.stops[selectedStop];

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[minmax(360px,420px)_1fr]">
      {/* Map: first on mobile, right column on desktop */}
      <div className="relative isolate h-[52dvh] min-h-[320px] border-b lg:order-2 lg:h-auto lg:min-h-0 lg:border-b-0">
        {sim ? <MapView sim={sim} selectedStop={selectedStop} onSelectStop={setSelectedStop} /> : <MapSkeleton />}
        {mapMode === "live" && <LiveTracker />}
        <div role="radiogroup" aria-label="Map source" className="absolute top-3 left-3 z-[700] inline-flex h-9 rounded-xl border bg-white/95 p-1 shadow-sm backdrop-blur">
          {([
            ["sim", sim?.mode === "live" ? "TrueTransit (live)" : "TrueTransit (simulated)"],
            ["live", "Official live (TransLoc)"],
          ] as const).map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={mapMode === v}
              onClick={() => setMapMode(v)}
              className={cn(
                "flex items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                mapMode === v ? "bg-navy text-white" : "text-muted-foreground hover:text-navy",
              )}
            >
              {v === "live" && <span className={cn("size-1.5 rounded-full", mapMode === v ? "bg-emerald-400" : "bg-emerald-500")} />}
              {label}
            </button>
          ))}
        </div>
        {sim && mapMode === "sim" && (
          <div className="absolute bottom-6 left-3 z-[600] hidden w-[340px] lg:block">
            <DemoControls sim={sim} selectedStop={selectedStop} defaultOpen={false} />
          </div>
        )}
      </div>

      <aside className="min-h-0 overflow-y-auto bg-background lg:order-1 lg:border-r" aria-label="Arrivals and conditions">
        <div className="space-y-6 p-4 sm:p-5">
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase" htmlFor="stop-select">
              Your stop
            </label>
            <Select items={STOP_ITEMS} value={String(selectedStop)} onValueChange={(v) => v !== null && setSelectedStop(Number(v))}>
              <SelectTrigger id="stop-select" className="h-11 w-full bg-white text-[15px] font-medium text-navy">
                <MapPin className="text-orange" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-80">
                {route.stops.map((s) => (
                  <SelectItem key={s.id} value={String(s.index)}>
                    <span className="w-5 text-right text-[11px] text-muted-foreground tabular-nums">{s.index + 1}</span>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Stop {selectedStop + 1} of {route.stops.length}
              {stop.utsRef ? ` · UTS stop #${stop.utsRef}` : ""} · tap any stop on the map
            </p>
          </div>

          {sim && <ServiceNotice sim={sim} />}

          <section>
            <SectionTitle>Arriving</SectionTitle>
            {sim ? <Arrivals sim={sim} stopIndex={selectedStop} /> : <PanelSkeleton />}
          </section>

          {sim && (
            <details className="group">
              <summary className="mb-2.5 flex cursor-pointer list-none items-center justify-between gap-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase [&::-webkit-details-marker]:hidden">
                All stops · next bus
                <span className="text-[11px] font-medium tracking-normal normal-case group-open:hidden">Show</span>
                <span className="hidden text-[11px] font-medium tracking-normal normal-case group-open:inline">Hide</span>
              </summary>
              <StopList etasByStop={sim.predictionsByStop} selectedStop={selectedStop} onSelectStop={setSelectedStop} />
            </details>
          )}

          <section>
            <SectionTitle>Unusual stops</SectionTitle>
            {sim ? <AlertsPanel sim={sim} /> : <PanelSkeleton short />}
          </section>

          <section>
            <SectionTitle>Conditions</SectionTitle>
            {sim ? <ConditionsPanel sim={sim} /> : <PanelSkeleton />}
          </section>

          {sim && <ReportDialog sim={sim} selectedStop={selectedStop} />}

          {sim && (
            <div className="lg:hidden">
              <DemoControls sim={sim} selectedStop={selectedStop} defaultOpen={false} />
            </div>
          )}

          <p className="pb-2 text-[11px] leading-relaxed text-muted-foreground">
            Route shape, stops and service hours from UVA&apos;s published GTFS schedule (via TransLoc).
            {sim?.mode === "live"
              ? `Live: ${sim.vehicles.length} Gold Line ${sim.vehicles.length === 1 ? "bus" : "buses"} from the unofficial RideSystems feed behind UVA's public tracker; ETAs from the TrueTransit model.`
              : sim?.vehicleFeed?.configured
                ? `No Gold Line bus is reporting on the live feed (${sim.vehicleFeed.status ?? "unknown"}), so shuttle movement is simulated.`
                : "Shuttle movement is a deterministic simulation; no live vehicle feed is configured."}
          </p>
        </div>
      </aside>
    </div>
  );
}

/** Scheduled Gold Line service at the simulated time, from the UVA GTFS schedule. */
function ServiceNotice({ sim }: { sim: Snapshot }) {
  const { service } = sim;
  if (sim.mode === "live") return null;
  if (service.inService && service.current) {
    return (
      <p className="-mt-3 text-xs text-muted-foreground">
        Scheduled service until {formatClock(service.current.end)} today (UVA GTFS schedule).
      </p>
    );
  }
  const next = service.next;
  return (
    <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-[13px] text-amber-900">
      <p className="font-semibold">No scheduled Gold Line service right now</p>
      <p className="mt-0.5 text-xs leading-relaxed text-amber-900/80">
        {next
          ? `Next scheduled service: ${DAY_NAMES[next.dayOfWeek]} ${formatClock(next.start)}. `
          : "No service found in the published schedule for the coming week. "}
        The buses below are a simulated demo. Source: UVA GTFS schedule.
      </p>
    </div>
  );
}

/** AI-corrected arrivals for the selected stop (Issue #3). */
function Arrivals({ sim, stopIndex }: { sim: Snapshot; stopIndex: number }) {
  const labels = useMemo(() => Object.fromEntries(sim.vehicles.map((v) => [v.id, v.label])), [sim.vehicles]);
  const extended = sim.activeStationary.filter((e) => e.category === "possible-extended-stop").map((e) => e.vehicleId);
  return (
    <StopDetailsView
      stopIndex={stopIndex}
      etas={sim.predictionsByStop[stopIndex] ?? []}
      asOf={sim.t}
      clockRate={sim.mode === "live" ? 1 : sim.running ? sim.speed : 0}
      vehicleLabels={labels}
      extendedVehicleIds={extended}
      dataSource={sim.mode}
    />
  );
}

/** The official TransLoc tracker, embedded unmodified. Its buses are real; our predictions are not applied to it. */
function LiveTracker() {
  return (
    <div className="absolute inset-0 z-[650] flex flex-col bg-white">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-emerald-50 px-3 pt-14 pb-2 text-xs text-emerald-900 sm:pt-2 sm:pl-[330px]">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          Live · official UTS tracker by TransLoc
        </span>
        <span className="text-emerald-900/70">Real buses. TrueTransit predictions are not applied to this view.</span>
        <a href={TRANSLOC_URL} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline">
          Open in new tab <ExternalLink className="size-3" />
        </a>
      </div>
      <iframe src={TRANSLOC_URL} title="Official UTS live tracker (TransLoc)" className="min-h-0 w-full flex-1 border-0" referrerPolicy="no-referrer" />
    </div>
  );
}

function MapSkeleton() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-[#eef0f3]">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <span className="size-2 animate-pulse rounded-full bg-orange" />
        Loading map…
      </div>
    </div>
  );
}

function PanelSkeleton({ short }: { short?: boolean }) {
  return <div className={short ? "h-12 animate-pulse rounded-xl bg-muted" : "h-28 animate-pulse rounded-xl bg-muted"} />;
}
