"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { Loader2, MapPin, WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { route } from "@/lib/route";
import { GOLD_LINE_ID } from "@/lib/lines";
import { ALL_LINES_ID, useSelectedLine } from "@/lib/line-selection";
import { NetworkDashboard } from "@/components/network/network-dashboard";
import { LineDashboard } from "@/components/lines/line-dashboard";
import { getController, useLive } from "@/lib/live/store";
import type { Snapshot } from "@/lib/live/controller";
import { DAY_NAMES } from "@/lib/sim/engine";
import { formatClock } from "@/lib/format";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SectionTitle } from "@/components/bits";
import { StopDetailsView, StopList } from "@/components/StopDetailsView";
import { ConditionsPanel } from "./conditions-panel";
import { AlertsPanel } from "./alerts-panel";
import { ReportDialog } from "./report-dialog";

const MapView = dynamic(() => import("./map-view"), {
  ssr: false,
  loading: () => <MapSkeleton />,
});

/** Emmet St @ Central Grounds Garage: a central, busy default. */
const DEFAULT_STOP = route.stops.findIndex((s) => s.name.includes("Central Grounds Garage"));

const STOP_ITEMS = route.stops.map((s) => ({ value: String(s.index), label: s.name }));

/**
 * The selected view: every line at once (default), the Gold Line's full TrueTransit view,
 * or the generic view for any other line.
 */
export function Dashboard() {
  const lineId = useSelectedLine();
  if (lineId === ALL_LINES_ID) return <NetworkDashboard />;
  if (lineId !== GOLD_LINE_ID) return <LineDashboard key={lineId} lineId={lineId} />;
  return <GoldDashboard />;
}

function GoldDashboard() {
  const sim = useLive();
  // null = no stop selected: the whole route is shown and the sidebar lists every stop.
  const [selectedStop, setSelectedStop] = useState<number | null>(DEFAULT_STOP);
  const stop = selectedStop === null ? null : route.stops[selectedStop];
  // Tapping the selected stop again (map or stop list) deselects it.
  const toggleStop = (index: number) => setSelectedStop((cur) => (cur === index ? null : index));

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[minmax(360px,420px)_1fr]">
      {/* Map: first on mobile, right column on desktop */}
      <div className="relative isolate h-[52dvh] min-h-[320px] border-b lg:order-2 lg:h-auto lg:min-h-0 lg:border-b-0">
        {sim ? <MapView sim={sim} selectedStop={selectedStop} onSelectStop={toggleStop} /> : <MapSkeleton />}
        {sim && <FeedBanner sim={sim} />}
      </div>

      <aside className="min-h-0 overflow-y-auto bg-background lg:order-1 lg:border-r" aria-label="Arrivals and conditions">
        <div className="space-y-6 p-4 sm:p-5">
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase" htmlFor="stop-select">
              Your stop
            </label>
            <Select items={STOP_ITEMS} value={selectedStop === null ? null : String(selectedStop)} onValueChange={(v) => v !== null && setSelectedStop(Number(v))}>
              <SelectTrigger id="stop-select" className="h-11 w-full bg-white text-[15px] font-medium text-navy">
                <MapPin className="text-orange" />
                <SelectValue placeholder="Choose a stop" />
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
              {stop ? (
                <>
                  Stop {stop.index + 1} of {route.stops.length}
                  {stop.utsRef ? ` · UTS stop #${stop.utsRef}` : ""} · tap it again on the map to see the whole route
                </>
              ) : (
                `${route.stops.length} stops · tap any stop on the map`
              )}
            </p>
          </div>

          {sim && <ServiceNotice sim={sim} />}

          {selectedStop !== null ? (
            <section>
              <SectionTitle>Arriving</SectionTitle>
              {sim ? <Arrivals sim={sim} stopIndex={selectedStop} /> : <PanelSkeleton />}
            </section>
          ) : (
            sim && (
              <section>
                <SectionTitle>All stops · next bus</SectionTitle>
                <StopList etasByStop={sim.predictionsByStop} selectedStop={null} onSelectStop={toggleStop} />
              </section>
            )
          )}

          {sim && selectedStop !== null && (
            <details className="group">
              <summary className="mb-2.5 flex cursor-pointer list-none items-center justify-between gap-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase [&::-webkit-details-marker]:hidden">
                All stops · next bus
                <span className="text-[11px] font-medium tracking-normal normal-case group-open:hidden">Show</span>
                <span className="hidden text-[11px] font-medium tracking-normal normal-case group-open:inline">Hide</span>
              </summary>
              <StopList etasByStop={sim.predictionsByStop} selectedStop={selectedStop} onSelectStop={toggleStop} />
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

          <p className="pb-2 text-[11px] leading-relaxed text-muted-foreground">
            Route shape, stops and service hours from UVA&apos;s published GTFS schedule (via TransLoc). Bus positions from
            the unofficial RideSystems feed behind UVA&apos;s public tracker; arrival times from the TrueTransit model.
          </p>
        </div>
      </aside>
    </div>
  );
}

/** Scheduled Gold Line service now, from the UVA GTFS schedule. Shown when no bus is reporting. */
function ServiceNotice({ sim }: { sim: Snapshot }) {
  const { service } = sim;
  if (sim.vehicles.length > 0 || sim.feed.connection !== "live") return null;
  if (service.inService && service.current) {
    return (
      <div role="status" className="rounded-xl border bg-white px-3.5 py-3 text-[13px] text-navy">
        <p className="font-semibold">No Gold Line bus is reporting right now</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          Service is scheduled until {formatClock(service.current.end)} today (UVA GTFS schedule), but no bus has reported a position in the last 3 minutes.
        </p>
      </div>
    );
  }
  const next = service.next;
  return (
    <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-[13px] text-amber-900">
      <p className="font-semibold">No scheduled Gold Line service right now</p>
      <p className="mt-0.5 text-xs leading-relaxed text-amber-900/80">
        {next
          ? `Next scheduled service: ${DAY_NAMES[next.dayOfWeek]} ${formatClock(next.start)}.`
          : "No service found in the published schedule for the coming week."}{" "}
        Source: UVA GTFS schedule.
      </p>
    </div>
  );
}

/** Vehicle feed connection problems, over the map. Silent while connected. */
function FeedBanner({ sim }: { sim: Snapshot }) {
  const { feed } = sim;
  const now = useNow();
  if (feed.connection === "live") return null;
  const retryIn = feed.nextPollAt !== null ? Math.max(0, Math.ceil((feed.nextPollAt - now) / 1000)) : null;
  const lastSeen = feed.lastSuccessAt !== null ? Math.round((now - feed.lastSuccessAt) / 1000) : null;
  const error = feed.connection === "error";
  return (
    <div
      role="status"
      className={cn(
        "absolute inset-x-3 top-3 z-[700] flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs shadow-sm backdrop-blur sm:right-auto sm:max-w-md",
        error ? "border-red-200 bg-red-50/95 text-red-900" : "border-amber-200 bg-amber-50/95 text-amber-900",
      )}
    >
      {error ? <WifiOff className="mt-0.5 size-4 shrink-0" /> : <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" />}
      <div className="min-w-0 flex-1">
        <p className="font-semibold">
          {feed.connection === "connecting"
            ? "Connecting to the live bus feed…"
            : error
              ? feed.disabled
                ? "Live bus feed is turned off"
                : "Can't reach the live bus feed"
              : "Live feed interrupted · reconnecting…"}
        </p>
        {feed.connection !== "connecting" && (
          <p className="mt-0.5 leading-snug opacity-80">
            {feed.lastError}
            {lastSeen !== null && sim.vehicles.length > 0 ? ` Showing positions from ${lastSeen}s ago.` : ""}
            {retryIn !== null ? ` Retrying in ${retryIn}s.` : ""}
          </p>
        )}
      </div>
      {error && !feed.disabled && (
        <button
          type="button"
          onClick={() => void getController().pollNow()}
          className="shrink-0 rounded-md border border-red-300 bg-white px-2 py-1 font-medium hover:bg-red-100 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          Retry now
        </button>
      )}
    </div>
  );
}

function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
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
      clockRate={1}
      vehicleLabels={labels}
      extendedVehicleIds={extended}
    />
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
