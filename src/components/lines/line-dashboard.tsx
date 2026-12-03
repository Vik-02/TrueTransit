"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { Bus, CalendarClock, ExternalLink, MapPin, Radio } from "lucide-react";
import { cn } from "@/lib/utils";
import { textOn, utsTrackerUrl, type TransitLine } from "@/lib/lines";
import { useLine, useLineStatus } from "@/lib/line-selection";
import type { Arrival, LineStatus } from "@/services/lineFeeds";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SectionTitle } from "@/components/bits";

const LineMap = dynamic(() => import("./line-map"), { ssr: false, loading: () => <MapSkeleton /> });

const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const formatAt = (ms: number) => clock.format(new Date(ms));

/** Re-render every `ms` so countdowns move between data updates. */
function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** The Rotunda: a line opens on its stop closest to Central Grounds. */
const GROUNDS: [number, number] = [38.0356, -78.5034];

export function defaultStop(line: TransitLine): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  const k = Math.cos((GROUNDS[0] * Math.PI) / 180);
  for (const s of line.stops) {
    const d = (s.lat - GROUNDS[0]) ** 2 + ((s.lon - GROUNDS[1]) * k) ** 2;
    if (d < bestD) {
      bestD = d;
      best = s.id;
    }
  }
  return best;
}

export function formatMinutesUntil(sec: number): string {
  if (sec < 30) return "Now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

/**
 * Any line other than the Gold Line: map, stop picker and upcoming arrivals. UTS lines
 * show live buses with TrueTransit's own ETAs (history tables from recorded trips plus a
 * neural network correction); CAT lines show the published timetable.
 */
export function LineDashboard({ lineId }: { lineId: string }) {
  const { line, error } = useLine(lineId);
  const status = useLineStatus(lineId, line?.agency);
  // Selection resets when the line changes (the parent keys this component by line id).
  // undefined = the line's default stop; null = deselected (whole line shown).
  const [selected, setSelected] = useState<string | null | undefined>(undefined);
  const stopId = selected === undefined ? (line ? defaultStop(line) : null) : selected;
  // Tapping the selected stop again deselects it.
  const toggleStop = (id: string) => setSelected(id === stopId ? null : id);

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[minmax(360px,420px)_1fr]">
      <div className="relative isolate h-[52dvh] min-h-[320px] border-b lg:order-2 lg:h-auto lg:min-h-0 lg:border-b-0">
        {line ? (
          <LineMap line={line} selectedStopId={stopId} onSelectStop={toggleStop} vehicles={status?.vehicles ?? []} />
        ) : (
          <MapSkeleton error={error} />
        )}
        {line?.agency === "uts" && (
          <a
            href={utsTrackerUrl(line.sourceRouteId)}
            target="_blank"
            rel="noreferrer"
            className="absolute top-3 left-3 z-[600] inline-flex h-9 items-center gap-1.5 rounded-xl border bg-white/95 px-3 text-xs font-medium text-navy shadow-sm backdrop-blur hover:bg-white"
          >
            <span className="size-1.5 rounded-full bg-emerald-500" />
            Official tracker (TransLoc) <ExternalLink className="size-3" />
          </a>
        )}
      </div>

      <aside className="min-h-0 overflow-y-auto bg-background lg:order-1 lg:border-r" aria-label="Line arrivals">
        <div className="space-y-6 p-4 sm:p-5">
          {line ? <LineHeader line={line} status={status} /> : <PanelSkeleton short />}

          {line && line.stops.length > 0 && (
            <div>
              <label className="mb-1.5 block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase" htmlFor="line-stop-select">
                Your stop
              </label>
              <Select
                items={line.stops.map((s) => ({ value: s.id, label: s.name }))}
                value={stopId}
                onValueChange={(v) => v !== null && setSelected(String(v))}
              >
                <SelectTrigger id="line-stop-select" className="h-11 w-full bg-white text-[15px] font-medium text-navy">
                  <MapPin className="text-orange" />
                  <SelectValue placeholder="Choose a stop" />
                </SelectTrigger>
                <SelectContent className="max-h-80">
                  {line.stops.map((s, i) => (
                    <SelectItem key={s.id} value={s.id}>
                      <span className="w-5 text-right text-[11px] text-muted-foreground tabular-nums">{i + 1}</span>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1.5 text-xs text-muted-foreground">
                {line.stops.length} stops · tap any stop on the map
              </p>
            </div>
          )}

          {line && (
            <section>
              <SectionTitle>{line.agency === "cat" ? "Scheduled departures" : "Arriving"}</SectionTitle>
              {!stopId ? (
                <p className="rounded-xl border border-dashed bg-white px-3.5 py-4 text-[13px] leading-relaxed text-muted-foreground">
                  Tap a stop on the map or pick one above to see its next {line.agency === "cat" ? "departures" : "arrivals"}.
                </p>
              ) : status ? (
                <StopArrivals line={line} status={status} stopId={stopId} />
              ) : (
                <PanelSkeleton />
              )}
            </section>
          )}

          {line && status && (
            <details className="group">
              <summary className="mb-2.5 flex cursor-pointer list-none items-center justify-between gap-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase [&::-webkit-details-marker]:hidden">
                All stops · next bus
                <span className="text-[11px] font-medium tracking-normal normal-case group-open:hidden">Show</span>
                <span className="hidden text-[11px] font-medium tracking-normal normal-case group-open:inline">Hide</span>
              </summary>
              <AllStops line={line} status={status} selected={stopId} onSelect={toggleStop} />
            </details>
          )}

          {line && <SourceNote line={line} status={status} />}
        </div>
      </aside>
    </div>
  );
}

function LineHeader({ line, status }: { line: TransitLine; status: LineStatus | null }) {
  const live = line.agency === "uts";
  const n = status?.vehicles.length ?? 0;
  return (
    <div className="rounded-xl border bg-white p-3.5">
      <div className="flex items-center gap-3">
        <span
          className="flex size-10 shrink-0 items-center justify-center rounded-lg text-sm font-bold"
          style={{ background: line.color, color: textOn(line.color) }}
          aria-hidden
        >
          {line.shortName ?? <Bus className="size-5" />}
        </span>
        <div className="min-w-0">
          <h1 className="truncate text-[15px] font-semibold text-navy">{line.name}</h1>
          <p className="truncate text-xs text-muted-foreground">
            {line.variant ? `${line.variant} · ` : ""}
            {live ? "UVA University Transit Service" : "Charlottesville Area Transit"}
          </p>
        </div>
      </div>
      <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
        {live ? (
          status?.status === "disabled" ? (
            <>Live data is turned off on this server (TRANSLOC_VEHICLES_URL=off).</>
          ) : status?.status === "unavailable" ? (
            <>
              <Radio className="size-3.5 text-amber-600" /> Live bus feed unavailable right now; retrying.
            </>
          ) : status ? (
            <>
              <span className={cn("size-1.5 rounded-full", n ? "bg-emerald-500" : "bg-slate-300")} />
              {n ? `${n} ${n === 1 ? "bus" : "buses"} reporting live` : "No buses on this line are reporting right now"}
            </>
          ) : (
            <>Connecting to the live bus feed…</>
          )
        ) : (
          <>
            <CalendarClock className="size-3.5" /> Published timetable · no live positions for CAT
          </>
        )}
      </p>
    </div>
  );
}

function StopArrivals({ line, status, stopId }: { line: TransitLine; status: LineStatus; stopId: string }) {
  const now = useNow();
  const busNames = useMemo(() => Object.fromEntries(status.vehicles.map((v) => [v.vehicleId, v.callName])), [status.vehicles]);
  const upcoming = (status.arrivals[stopId] ?? []).filter((a) => a.at >= now - 30_000).slice(0, 4);

  if (!upcoming.length) {
    return (
      <div className="rounded-xl border border-dashed bg-white px-3.5 py-4 text-[13px] text-muted-foreground">
        {line.agency === "cat"
          ? "No more scheduled CAT departures from this stop in the next day."
          : status.status === "disabled"
            ? "Live bus data is turned off, so there are no arrival predictions."
            : `No bus on this line is reporting right now, so there is nothing to predict. ${line.variant ? `This variant runs "${line.variant}", so it may not be in service.` : "The line may not be running."}`}
      </div>
    );
  }

  return (
    <ul className="space-y-2" aria-label="Upcoming arrivals">
      {upcoming.map((a, i) => (
        <ArrivalRow key={`${a.at}-${a.vehicleId ?? i}`} a={a} now={now} busName={a.vehicleId ? busNames[a.vehicleId] : undefined} first={i === 0} />
      ))}
    </ul>
  );
}

function ArrivalRow({ a, now, busName, first }: { a: Arrival; now: number; busName?: string; first: boolean }) {
  const sec = Math.max(0, (a.at - now) / 1000);
  return (
    <li className={cn("flex items-center gap-3 rounded-xl border bg-white px-3.5 py-3", first && "border-navy/20 shadow-sm")}>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium text-navy">
          {a.source === "schedule" ? (a.headsign ?? "Scheduled trip") : busName ? `Bus ${busName}` : "Next bus"}
        </div>
        <div className="text-xs text-muted-foreground">
          {a.source === "schedule" ? "Scheduled" : "TrueTransit AI"} · {formatAt(a.at)}
        </div>
      </div>
      <div className={cn("text-right tabular-nums", first ? "text-xl font-semibold text-navy" : "text-base font-medium text-navy/80")}>
        {formatMinutesUntil(sec)}
      </div>
    </li>
  );
}

function AllStops({ line, status, selected, onSelect }: { line: TransitLine; status: LineStatus; selected: string | null; onSelect: (id: string) => void }) {
  const now = useNow(15_000);
  return (
    <ul className="divide-y overflow-hidden rounded-xl border bg-white" aria-label={`${line.name} stops`}>
      {line.stops.map((s, i) => {
        const next = (status.arrivals[s.id] ?? []).find((a) => a.at >= now - 30_000);
        return (
          <li key={s.id}>
            <button
              type="button"
              onClick={() => onSelect(s.id)}
              aria-current={s.id === selected ? "true" : undefined}
              className={cn(
                "flex w-full items-center gap-3 px-3 py-2 text-left text-[13px] transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none",
                s.id === selected && "bg-orange-50",
              )}
            >
              <span className="w-5 text-right text-[11px] text-muted-foreground tabular-nums">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-navy">{s.name}</span>
              <span className="text-xs text-muted-foreground tabular-nums">{next ? formatMinutesUntil((next.at - now) / 1000) : "–"}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function SourceNote({ line, status }: { line: TransitLine; status: LineStatus | null }) {
  const m = status?.model;
  return (
    <p className="pb-2 text-[11px] leading-relaxed text-muted-foreground">
      {line.agency === "uts" ? (
        <>
          Arrival times are TrueTransit&apos;s own predictions, not TransLoc&apos;s: the server records when every UTS bus really reaches each
          stop, builds stop-to-stop travel times from that history (starting from the published schedule), and a neural network trained on
          the recorded trips corrects them from each bus&apos;s live GPS (speed, time stopped, distance ahead), time of day, rain and how the
          line has been running.
          {m?.lineMethod === "neural"
            ? " On this line the neural network is active (trained on this line's own recorded trips)."
            : m?.lineMethod === "history"
              ? " This line is still collecting trips: its ETAs use its history table until the network has trained on enough of them."
              : ""}
          {m ? ` ${m.note}` : ""} Route, stops and bus positions come from the unofficial RideSystems feed behind UVA&apos;s public TransLoc map.
        </>
      ) : (
        "Route, stops and departure times from CAT's published GTFS schedule (City of Charlottesville). Times are scheduled, not live: CAT has no public real-time feed TrueTransit can read, so delays are not reflected."
      )}
    </p>
  );
}

function MapSkeleton({ error }: { error?: string | null }) {
  return (
    <div className="flex h-full w-full items-center justify-center bg-[#eef0f3] p-6 text-center">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        {error ? (
          error
        ) : (
          <>
            <span className="size-2 animate-pulse rounded-full bg-orange" />
            Loading map…
          </>
        )}
      </div>
    </div>
  );
}

function PanelSkeleton({ short }: { short?: boolean }) {
  return <div className={short ? "h-16 animate-pulse rounded-xl bg-muted" : "h-28 animate-pulse rounded-xl bg-muted"} />;
}
