"use client";

import { useId, useMemo, useState } from "react";
import { Navigation, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { arrivalsAtStation, type Network, type Run, type Station } from "@/lib/network";
import { useNow } from "@/lib/use-now";
import { LineBadge, SourcePill, formatAt, formatIn } from "./bits";

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Stations whose name (or a serving line's name) contains every word of the query. */
export function searchStations(net: Network, query: string, limit = 8): Station[] {
  const words = norm(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  const scored: { s: Station; score: number }[] = [];
  for (const s of net.stations) {
    const name = norm(s.name);
    const hay = `${name} ${s.lineIds.map((id) => norm(net.lineById.get(id)?.name ?? "")).join(" ")}`;
    if (!words.every((w) => hay.includes(w))) continue;
    const score = (words.every((w) => name.includes(w)) ? 10 : 0) + (name.startsWith(words[0]) ? 5 : 0) + s.lineIds.length;
    scored.push({ s, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name)).slice(0, limit).map((x) => x.s);
}

/** Text box with matching stops listed underneath. */
export function StationSearch({
  net,
  placeholder,
  onPick,
  autoFocus,
  label,
}: {
  net: Network;
  placeholder: string;
  onPick: (s: Station) => void;
  autoFocus?: boolean;
  label: string;
}) {
  const [q, setQ] = useState("");
  const listId = useId();
  const results = useMemo(() => searchStations(net, q), [net, q]);
  return (
    <div className="relative">
      <label className="sr-only" htmlFor={`${listId}-input`}>
        {label}
      </label>
      <div className="flex h-11 items-center gap-2 rounded-lg border bg-white px-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/40">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          id={`${listId}-input`}
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          autoFocus={autoFocus}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && results[0]) {
              onPick(results[0]);
              setQ("");
            }
            if (e.key === "Escape") setQ("");
          }}
          placeholder={placeholder}
          className="min-w-0 flex-1 bg-transparent text-[15px] text-navy outline-none placeholder:text-muted-foreground"
        />
        {q && (
          <button type="button" aria-label="Clear search" onClick={() => setQ("")} className="text-muted-foreground hover:text-navy">
            <X className="size-4" />
          </button>
        )}
      </div>
      {q && (
        <ul id={listId} role="listbox" className="absolute inset-x-0 top-12 z-30 max-h-80 overflow-y-auto rounded-lg border bg-white py-1 shadow-lg">
          {results.length ? (
            results.map((s) => (
              <li key={s.id} role="option" aria-selected={false}>
                <button
                  type="button"
                  onClick={() => {
                    onPick(s);
                    setQ("");
                  }}
                  className="flex w-full flex-col items-start gap-1 px-3 py-2 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                >
                  <span className="text-[13px] font-medium text-navy">{s.name}</span>
                  <span className="flex flex-wrap gap-1">
                    {s.lineIds.slice(0, 6).map((id) => {
                      const l = net.lineById.get(id);
                      return l ? <LineBadge key={id} line={l} short className="h-4 text-[10px]" /> : null;
                    })}
                    {s.lineIds.length > 6 && <span className="text-[10px] text-muted-foreground">+{s.lineIds.length - 6}</span>}
                  </span>
                </button>
              </li>
            ))
          ) : (
            <li className="px-3 py-2 text-[13px] text-muted-foreground">No stop matches “{q}”.</li>
          )}
        </ul>
      )}
    </div>
  );
}

/** Every line at a station with its next arrivals. */
export function StationPanel({
  net,
  station,
  runs,
  statusReady,
  onPlanFrom,
  onPlanTo,
  onSelectStation,
}: {
  net: Network;
  station: Station;
  runs: Run[];
  statusReady: boolean;
  onPlanFrom: () => void;
  onPlanTo: () => void;
  onSelectStation: (id: string) => void;
}) {
  const now = useNow();
  const groups = useMemo(() => arrivalsAtStation(net, station.id, runs, now, 3), [net, station.id, runs, now]);
  const nearby = useMemo(
    () =>
      (net.nearby.get(station.id) ?? []).slice(0, 4).map((n) => ({
        ...n,
        station: net.stationById.get(n.stationId)!,
        next: arrivalsAtStation(net, n.stationId, runs, now, 1),
      })),
    [net, station.id, runs, now],
  );

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg leading-snug font-semibold text-navy">{station.name}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {station.lineIds.length} {station.lineIds.length === 1 ? "line stops" : "lines stop"} here
        </p>
        <div className="mt-2.5 flex gap-2">
          <button type="button" onClick={onPlanFrom} className={actionCls}>
            <Navigation className="size-3.5" /> Trip from here
          </button>
          <button type="button" onClick={onPlanTo} className={actionCls}>
            <Navigation className="size-3.5 rotate-180" /> Trip to here
          </button>
        </div>
      </div>

      <ul className="space-y-2" aria-label={`Arrivals at ${station.name}`}>
        {groups.map(({ line, arrivals }) => (
          <li key={line.id} className={cn("rounded-xl border bg-white px-3.5 py-3", !arrivals.length && "bg-white/60")}>
            <div className="flex items-start gap-2.5">
              <LineBadge line={line} className="mt-0.5" />
              <div className="min-w-0 flex-1">
                {line.variant && <div className="truncate text-[11px] text-muted-foreground">{line.variant}</div>}
              </div>
              {arrivals[0] && <SourcePill source={arrivals[0].run.source} />}
            </div>
            {arrivals.length ? (
              <ol className="mt-2 space-y-1.5">
                {arrivals.map((a, k) => (
                  <li key={`${a.run.key}-${a.at}`} className="flex items-baseline gap-3">
                    <span className={cn("w-16 shrink-0 tabular-nums", k === 0 ? "text-lg font-semibold text-navy" : "text-sm font-medium text-navy/75")}>
                      {formatIn(a.at - now)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                      {formatAt(a.at)}
                      {a.run.label ? ` · ${a.run.label}` : ""}
                      {a.run.headsign ? ` · ${a.run.headsign}` : ""}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-1.5 text-xs text-muted-foreground">
                {!statusReady
                  ? "Loading…"
                  : line.agency === "cat"
                    ? "No scheduled trips in the next 2½ hours."
                    : "No bus on this line is reporting right now."}
              </p>
            )}
          </li>
        ))}
      </ul>

      {nearby.length > 0 && (
        <div>
          <h3 className="mb-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Nearby stops · next bus</h3>
          <ul className="divide-y overflow-hidden rounded-xl border bg-white">
            {nearby.map((n) => {
              const s = n.station;
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => onSelectStation(s.id)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] text-navy">{s.name}</span>
                      <span className="mt-1 flex flex-wrap gap-x-2.5 gap-y-1">
                        {n.next.slice(0, 5).map(({ line, arrivals }) => (
                          <span key={line.id} className="inline-flex items-center gap-1">
                            <LineBadge line={line} short className="h-4 text-[10px]" />
                            <span className="text-[11px] text-muted-foreground tabular-nums">{arrivals[0] ? formatIn(arrivals[0].at - now) : "–"}</span>
                          </span>
                        ))}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">{Math.max(1, Math.round(n.walkSec / 60))} min walk</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

const actionCls =
  "inline-flex h-8 items-center gap-1.5 rounded-lg border bg-white px-2.5 text-xs font-medium text-navy hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none";
