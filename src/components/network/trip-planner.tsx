"use client";

import { useState } from "react";
import { ArrowDownUp, ArrowRight, Crosshair, Footprints, LocateFixed, MapPin, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { distanceM, endpointName, type Endpoint, type Network, type PlanResult, type RideLeg, type TripOption } from "@/lib/network";
import { useNow } from "@/lib/use-now";
import { LineBadge, SourcePill, formatAt, formatDurationMin, formatIn } from "./bits";
import { StationSearch } from "./station-panel";

/** "Near <closest stop>" for a point picked on the map or from GPS. */
export function pointLabel(net: Network, lat: number, lon: number, prefix: string): string {
  let best: { name: string; d: number } | null = null;
  for (const s of net.stations) {
    const d = distanceM([lat, lon], [s.lat, s.lon]);
    if (!best || d < best.d) best = { name: s.name, d };
  }
  if (best && best.d < 40) return best.name;
  return best && best.d < 800 ? `${prefix} near ${best.name}` : prefix;
}

interface Props {
  net: Network;
  from: Endpoint | null;
  to: Endpoint | null;
  setFrom: (e: Endpoint | null) => void;
  setTo: (e: Endpoint | null) => void;
  picking: "from" | "to" | null;
  setPicking: (p: "from" | "to" | null) => void;
  plan: PlanResult | null;
  selected: number;
  onSelect: (i: number) => void;
  statusReady: boolean;
}

export function TripPlanner({ net, from, to, setFrom, setTo, picking, setPicking, plan, selected, onSelect, statusReady }: Props) {
  const [geoError, setGeoError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  const locate = () => {
    if (!("geolocation" in navigator)) {
      setGeoError("This browser can't share your location.");
      return;
    }
    setLocating(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setLocating(false);
        const { latitude: lat, longitude: lon } = p.coords;
        setFrom({ kind: "point", lat, lon, label: pointLabel(net, lat, lon, "Your location") });
      },
      (e) => {
        setLocating(false);
        setGeoError(e.code === e.PERMISSION_DENIED ? "Location permission was denied." : "Couldn't get your location.");
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    );
  };

  return (
    <div className="space-y-4">
      <div className="relative space-y-2">
        <EndpointField
          kind="from"
          net={net}
          value={from}
          onChange={setFrom}
          picking={picking === "from"}
          onPickOnMap={() => setPicking(picking === "from" ? null : "from")}
          extra={
            <button type="button" onClick={locate} disabled={locating} className={chipCls}>
              <LocateFixed className="size-3.5" /> {locating ? "Locating…" : "My location"}
            </button>
          }
        />
        <EndpointField
          kind="to"
          net={net}
          value={to}
          onChange={setTo}
          picking={picking === "to"}
          onPickOnMap={() => setPicking(picking === "to" ? null : "to")}
        />
        {(from || to) && (
          <button
            type="button"
            aria-label="Swap start and destination"
            title="Swap"
            onClick={() => {
              setFrom(to);
              setTo(from);
            }}
            className="absolute top-[38px] -right-1 z-10 flex size-8 items-center justify-center rounded-full border bg-white text-navy shadow-sm hover:bg-muted"
          >
            <ArrowDownUp className="size-3.5" />
          </button>
        )}
        {geoError && <p className="text-xs text-red-700">{geoError}</p>}
      </div>

      {from && to ? (
        plan ? (
          <Results net={net} plan={plan} selected={selected} onSelect={onSelect} statusReady={statusReady} />
        ) : null
      ) : (
        <p className="rounded-xl border border-dashed bg-white px-3.5 py-4 text-[13px] leading-relaxed text-muted-foreground">
          Choose where you&apos;re starting and where you&apos;re going: search for a stop, use your location, or tap{" "}
          <span className="font-medium text-navy">Pick on map</span>. TrueTransit lists the buses that get you there soonest, including
          one-transfer trips and short walks.
        </p>
      )}
    </div>
  );
}

function EndpointField({
  kind,
  net,
  value,
  onChange,
  picking,
  onPickOnMap,
  extra,
}: {
  kind: "from" | "to";
  net: Network;
  value: Endpoint | null;
  onChange: (e: Endpoint | null) => void;
  picking: boolean;
  onPickOnMap: () => void;
  extra?: React.ReactNode;
}) {
  const label = kind === "from" ? "From" : "To";
  const dot = kind === "from" ? "bg-emerald-600" : "bg-orange";
  if (value) {
    return (
      <div className="flex h-11 items-center gap-2.5 rounded-lg border bg-white pr-9 pl-3">
        <span className={cn("size-2.5 shrink-0 rounded-full", dot)} aria-hidden />
        <span className="w-9 shrink-0 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{label}</span>
        <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-navy">{endpointName(net, value)}</span>
        <button type="button" aria-label={`Clear ${label.toLowerCase()}`} onClick={() => onChange(null)} className="text-muted-foreground hover:text-navy">
          <X className="size-4" />
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <span className={cn("size-2.5 shrink-0 rounded-full", dot)} aria-hidden />
        <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{label}</span>
        <span className="ml-auto flex gap-1.5">
          {extra}
          <button type="button" onClick={onPickOnMap} aria-pressed={picking} className={cn(chipCls, picking && "border-navy bg-navy text-white hover:bg-navy")}>
            <Crosshair className="size-3.5" /> {picking ? "Tap the map…" : "Pick on map"}
          </button>
        </span>
      </div>
      <StationSearch
        net={net}
        label={kind === "from" ? "Starting stop" : "Destination stop"}
        placeholder={kind === "from" ? "Search a starting stop" : "Search a destination stop"}
        onPick={(s) => onChange({ kind: "station", stationId: s.id })}
      />
    </div>
  );
}

function Results({ net, plan, selected, onSelect, statusReady }: { net: Network; plan: PlanResult; selected: number; onSelect: (i: number) => void; statusReady: boolean }) {
  const now = useNow();
  if (plan.noAccessFrom || plan.noAccessTo) {
    return (
      <Notice>
        No bus stop within a 6-minute walk of {plan.noAccessFrom ? "the start" : "the destination"}. Try a point closer to a bus line.
      </Notice>
    );
  }
  return (
    <div className="space-y-2">
      {!statusReady && <Notice>Loading live arrivals…</Notice>}
      {statusReady && plan.options.length === 0 && (
        <Notice>
          No bus connects these places in the next 2 hours with at most one transfer
          {plan.walk ? "." : ". Lines may not be running now (several UTS lines only run before or after 6 PM)."}
        </Notice>
      )}
      <ol className="space-y-2" aria-label="Trip options">
        {plan.options.map((o, i) => (
          <li key={i}>
            <OptionCard net={net} o={o} now={now} open={i === selected} onClick={() => onSelect(i)} />
          </li>
        ))}
      </ol>
      {plan.walk && (
        <div className="flex items-center gap-2.5 rounded-xl border bg-white px-3.5 py-2.5 text-[13px] text-navy">
          <Footprints className="size-4 text-muted-foreground" />
          <span className="flex-1">Walk the whole way</span>
          <span className="text-muted-foreground">
            {formatDurationMin(plan.walk.sec * 1000)} · {(plan.walk.distanceM / 1609).toFixed(1)} mi
          </span>
        </div>
      )}
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Every UVA line uses TrueTransit&apos;s AI ETAs (recorded trip history + neural network, from live GPS); CAT uses its published timetable.
        Walking assumes about 3 mph. Live estimates can change as buses move.
      </p>
    </div>
  );
}

function OptionCard({ net, o, now, open, onClick }: { net: Network; o: TripOption; now: number; open: boolean; onClick: () => void }) {
  const rides = o.legs.filter((l): l is RideLeg => l.kind === "ride");
  const leaveIn = o.leaveAt - now;
  return (
    <div className={cn("overflow-hidden rounded-xl border bg-white", open ? "border-navy/30 shadow-sm ring-1 ring-navy/10" : "hover:border-navy/20")}>
      <button type="button" onClick={onClick} aria-expanded={open} className="w-full px-3.5 py-3 text-left focus-visible:bg-muted focus-visible:outline-none">
        <div className="flex items-baseline gap-2">
          <span className="text-[15px] font-semibold text-navy">{leaveIn < 30_000 ? "Leave now" : `Leave in ${formatIn(leaveIn)}`}</span>
          <span className="ml-auto text-[13px] text-navy">Arrive {formatAt(o.arriveAt)}</span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {o.legs.map((l, k) => (
            <span key={k} className="flex items-center gap-1">
              {k > 0 && <ArrowRight className="size-3 text-muted-foreground" />}
              {l.kind === "walk" ? (
                <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground">
                  <Footprints className="size-3.5" />
                  {Math.max(1, Math.round(l.sec / 60))}
                </span>
              ) : (
                <LineBadge line={net.lineById.get(l.lineId)!} short />
              )}
            </span>
          ))}
          <span className="ml-auto text-[11px] text-muted-foreground">
            {formatDurationMin(o.arriveAt - o.leaveAt)}
            {o.transfers ? ` · ${o.transfers} transfer` : ""}
          </span>
        </div>
      </button>
      {open && (
        <ol className="space-y-2.5 border-t bg-muted/30 px-3.5 py-3 text-[13px]">
          {o.legs.map((l, k) =>
            l.kind === "walk" ? (
              <li key={k} className="flex gap-2.5 text-muted-foreground">
                <Footprints className="mt-0.5 size-4 shrink-0" />
                <span>
                  Walk {Math.max(1, Math.round(l.sec / 60))} min to <span className="text-navy">{l.to}</span>
                </span>
              </li>
            ) : (
              <RideStep key={k} net={net} l={l} now={now} />
            ),
          )}
          <li className="flex gap-2.5 text-navy">
            <MapPin className="mt-0.5 size-4 shrink-0 text-orange" />
            <span>Arrive {formatAt(o.arriveAt)}</span>
          </li>
        </ol>
      )}
      {open && rides.some((r) => r.lapEstimate) && (
        <p className="border-t bg-muted/30 px-3.5 pb-2.5 text-[11px] text-muted-foreground">
          Arrival includes a full extra loop at the line&apos;s scheduled pace, so it is less certain.
        </p>
      )}
    </div>
  );
}

function RideStep({ net, l, now }: { net: Network; l: RideLeg; now: number }) {
  const line = net.lineById.get(l.lineId)!;
  const from = net.stationById.get(l.fromStationId)!;
  const to = net.stationById.get(l.toStationId)!;
  return (
    <li className="flex gap-2.5">
      <span className="mt-1 h-3.5 w-1 shrink-0 rounded-full" style={{ background: line.color }} aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <LineBadge line={line} />
          {l.run.label && <span className="text-xs text-muted-foreground">{l.run.label}</span>}
          <SourcePill source={l.run.source} />
        </div>
        <div className="text-navy">
          Board at <span className="font-medium">{from.name}</span> · {formatAt(l.depart)}{" "}
          <span className="text-muted-foreground">({formatIn(l.depart - now)})</span>
        </div>
        {l.run.headsign && <div className="text-xs text-muted-foreground">{l.run.headsign}</div>}
        <div className="text-navy">
          Get off at <span className="font-medium">{to.name}</span> · {formatAt(l.arrive)}
        </div>
      </div>
    </li>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl border border-dashed bg-white px-3.5 py-4 text-[13px] leading-relaxed text-muted-foreground">{children}</p>;
}

const chipCls =
  "inline-flex h-7 items-center gap-1 rounded-md border bg-white px-2 text-[11px] font-medium text-navy hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60";

