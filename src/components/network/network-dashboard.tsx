"use client";

import { useCallback, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { Loader2, MapPinned, Route as RouteIcon, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { endpointPosition, pathBetween, planTrips, type Endpoint, type Network, type RideLeg } from "@/lib/network";
import { useNetwork, useNetworkStatus, useRuns } from "@/lib/network-client";
import { useLive } from "@/lib/live/store";
import { useNow } from "@/lib/use-now";
import { StationPanel, StationSearch } from "./station-panel";
import { TripPlanner, pointLabel } from "./trip-planner";
import { LineBadge } from "./bits";
import type { MapHighlight, MapLeg } from "./network-map";

const NetworkMap = dynamic(() => import("./network-map"), { ssr: false, loading: () => <MapSkeleton /> });

type Tab = "stops" | "trip";

/**
 * The default view: every UTS and CAT line on one map. Tap a stop to see every line that
 * serves it and when each arrives; or plan a trip between two places.
 */
export function NetworkDashboard() {
  const { net, error } = useNetwork();
  if (!net) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        {error ? `Couldn't load the bus lines (${error}). Retrying…` : <MapSkeleton />}
      </div>
    );
  }
  return <NetworkView net={net} />;
}

function NetworkView({ net }: { net: Network }) {
  const statusState = useNetworkStatus();
  const gold = useLive();
  const runs = useRuns(statusState.status, gold, net);
  const statusReady = statusState.status !== null;

  const [tab, setTab] = useState<Tab>("stops");
  const [stationId, setStationId] = useState<string | null>(null);
  const [from, setFromState] = useState<Endpoint | null>(null);
  const [to, setToState] = useState<Endpoint | null>(null);
  const [picking, setPicking] = useState<"from" | "to" | null>(null);
  const [selectedOption, setSelectedOption] = useState(0);
  const setFrom = useCallback((e: Endpoint | null) => {
    setFromState(e);
    setSelectedOption(0);
  }, []);
  const setTo = useCallback((e: Endpoint | null) => {
    setToState(e);
    setSelectedOption(0);
  }, []);

  // Re-plan every 15 s (and whenever the inputs or live data change).
  const planClock = useNow(15_000);
  const plan = useMemo(
    () => (from && to ? planTrips(net, runs, from, to, planClock) : null),
    [net, runs, from, to, planClock],
  );
  const option = plan?.options[Math.min(selectedOption, Math.max(0, (plan?.options.length ?? 1) - 1))] ?? null;

  const station = stationId ? net.stationById.get(stationId) ?? null : null;

  // Re-fit only when the chosen trip or endpoints change, not on every live update.
  const optionKey = (option?.legs ?? []).map((l) => (l.kind === "ride" ? `${l.run.key}:${l.fromStopId}:${l.toStopId}` : "w")).join("|");
  const highlight = useMemo<MapHighlight>(() => {
    if (tab === "stops") {
      return { lineIds: station ? new Set(station.lineIds) : null, legs: [], from: null, to: null, fit: false };
    }
    const legs: MapLeg[] = (option?.legs ?? []).map((l) => {
      if (l.kind === "walk") return { path: l.path, color: "#232d4b", walk: true };
      const line = net.lineById.get(l.lineId)!;
      return { path: pathBetween(line, l.fromStopId, l.toStopId), color: line.color };
    });
    const rides = (option?.legs ?? []).filter((l): l is RideLeg => l.kind === "ride");
    return {
      lineIds: rides.length ? new Set(rides.map((r) => r.lineId)) : null,
      legs,
      from: from ? endpointPosition(net, from) : null,
      to: to ? endpointPosition(net, to) : null,
      fit: true,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, station, net, from, to, optionKey]);

  const onPick = useCallback(
    (lat: number, lon: number) => {
      if (!picking) return;
      const exact = net.stations.find((s) => s.lat === lat && s.lon === lon);
      const e: Endpoint = exact ? { kind: "station", stationId: exact.id } : { kind: "point", lat, lon, label: pointLabel(net, lat, lon, "Point on map") };
      if (picking === "from") setFrom(e);
      else setTo(e);
      setPicking(null);
    },
    [picking, net, setFrom, setTo],
  );

  // Tapping the selected stop again deselects it and zooms back out to the whole map.
  const [resetViewKey, setResetViewKey] = useState(0);
  const onSelectStation = useCallback(
    (id: string) => {
      if (tab === "stops" && id === stationId) {
        setStationId(null);
        setResetViewKey((k) => k + 1);
        return;
      }
      setStationId(id);
      setTab("stops");
    },
    [tab, stationId],
  );

  const vehicles = statusState.status?.uts.vehicles ?? [];
  const live = statusState.status?.uts;
  const busCount = vehicles.length;

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[minmax(360px,420px)_1fr]">
      <div className="relative isolate h-[48dvh] min-h-[300px] border-b lg:order-2 lg:h-auto lg:min-h-0 lg:border-b-0">
        <NetworkMap
          net={net}
          vehicles={vehicles}
          selectedStationId={tab === "stops" ? stationId : null}
          onSelectStation={onSelectStation}
          highlight={highlight}
          picking={picking}
          onPick={onPick}
          resetViewKey={resetViewKey}
        />
        {picking && (
          <div className="absolute inset-x-3 top-3 z-[700] flex items-center gap-2 rounded-xl border border-navy/20 bg-navy px-3.5 py-2.5 text-[13px] text-white shadow-lg sm:right-auto">
            <MapPinned className="size-4 shrink-0" />
            <span className="flex-1">Tap the map to set your {picking === "from" ? "start" : "destination"}</span>
            <button type="button" onClick={() => setPicking(null)} aria-label="Cancel" className="rounded p-0.5 hover:bg-white/15">
              <X className="size-4" />
            </button>
          </div>
        )}
        {!picking && statusState.failures > 0 && (
          <div role="status" className="absolute inset-x-3 top-3 z-[700] flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/95 px-3.5 py-2.5 text-xs text-amber-900 shadow-sm sm:right-auto sm:max-w-md">
            <Loader2 className="size-4 shrink-0 animate-spin" />
            Live data interrupted ({statusState.error}). Reconnecting…
          </div>
        )}
      </div>

      <aside className="min-h-0 overflow-y-auto bg-background lg:order-1 lg:border-r" aria-label="Stops and trip planner">
        <div className="space-y-5 p-4 sm:p-5">
          <div role="tablist" aria-label="Mode" className="grid h-10 grid-cols-2 rounded-xl border bg-white p-1">
            {([
              ["stops", "Stops & arrivals", MapPinned],
              ["trip", "Plan a trip", RouteIcon],
            ] as const).map(([v, label, Icon]) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={tab === v}
                onClick={() => {
                  setTab(v);
                  if (v === "stops") setPicking(null);
                }}
                className={cn(
                  "flex items-center justify-center gap-1.5 rounded-lg text-[13px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                  tab === v ? "bg-navy text-white" : "text-muted-foreground hover:text-navy",
                )}
              >
                <Icon className="size-4" />
                {label}
              </button>
            ))}
          </div>

          {tab === "stops" ? (
            <>
              <StationSearch net={net} label="Find a stop" placeholder="Find a stop or line" onPick={(s) => setStationId(s.id)} />
              {station ? (
                <StationPanel
                  net={net}
                  station={station}
                  runs={runs}
                  statusReady={statusReady}
                  onSelectStation={setStationId}
                  onPlanFrom={() => {
                    setFrom({ kind: "station", stationId: station.id });
                    setTab("trip");
                  }}
                  onPlanTo={() => {
                    setTo({ kind: "station", stationId: station.id });
                    setTab("trip");
                  }}
                />
              ) : (
                <Overview net={net} busCount={busCount} liveStatus={live?.status} />
              )}
            </>
          ) : (
            <TripPlanner
              net={net}
              from={from}
              to={to}
              setFrom={setFrom}
              setTo={setTo}
              picking={picking}
              setPicking={setPicking}
              plan={plan}
              selected={selectedOption}
              onSelect={setSelectedOption}
              statusReady={statusReady}
            />
          )}
        </div>
      </aside>
    </div>
  );
}

function Overview({ net, busCount, liveStatus }: { net: Network; busCount: number; liveStatus?: string }) {
  const uts = net.lines.filter((l) => l.agency === "uts");
  const cat = net.lines.filter((l) => l.agency === "cat");
  return (
    <div className="space-y-4">
      <p className="rounded-xl border border-dashed bg-white px-3.5 py-4 text-[13px] leading-relaxed text-muted-foreground">
        Tap any stop on the map, or search above, to see every line that stops there and when each one arrives.
      </p>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className={cn("size-1.5 rounded-full", liveStatus === "live" ? "bg-emerald-500" : "bg-amber-500")} />
        {liveStatus === "disabled"
          ? "Live UTS data is turned off on this server."
          : liveStatus
            ? `${busCount} UVA ${busCount === 1 ? "bus" : "buses"} reporting live right now · TrueTransit AI ETAs`
            : "Connecting to the live bus feed…"}
      </p>
      <LineGroup title="UVA UTS · live, AI ETAs" lines={uts} />
      <LineGroup title="CAT · timetable" lines={cat} />
    </div>
  );
}

function LineGroup({ title, lines }: { title: string; lines: Network["lines"] }) {
  return (
    <div>
      <h3 className="mb-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{title}</h3>
      <div className="flex flex-wrap gap-1.5">
        {lines.map((l) => (
          <LineBadge key={l.id} line={l} />
        ))}
      </div>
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
