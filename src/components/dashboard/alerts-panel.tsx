"use client";

import { CircleCheck, Coffee, OctagonPause } from "lucide-react";
import type { Snapshot } from "@/lib/live/controller";
import type { StationaryEvent } from "@/ai/detection";
import { formatClock, formatDuration } from "@/lib/format";

export function AlertsPanel({ sim }: { sim: Snapshot }) {
  const active = sim.activeStationary.filter((e) => e.category === "possible-extended-stop");
  const layovers = sim.activeStationary.filter((e) => e.category === "scheduled-layover");
  const activeIds = new Set(active.map((e) => e.id));
  const past = sim.extendedLog.filter((e) => !activeIds.has(e.id)).slice(0, 3);

  if (active.length === 0 && past.length === 0 && layovers.length === 0) {
    return (
      <div className="flex items-center gap-2.5 rounded-xl border border-dashed bg-white px-3.5 py-3 text-xs text-muted-foreground">
        <CircleCheck className="size-4 text-emerald-600" />
        No unusual stops detected. Buses flagged when stationary &gt;2.5 min at a stop, &gt;3 min elsewhere, or past
        their expected break departure.
      </div>
    );
  }

  return (
    <ul className="space-y-2">
      {active.map((e) => (
        <EventItem key={e.id} e={e} live />
      ))}
      {layovers.map((e) => (
        <li key={e.id} className="flex items-start gap-2.5 rounded-xl border bg-white p-3">
          <Coffee className="mt-0.5 size-4 text-navy" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2">
              <span className="text-sm font-medium text-navy">{e.vehicleId}</span>
              <span className="text-xs text-muted-foreground">Driver break</span>
              {e.expectedDepartT !== null && (
                <span className="ml-auto text-xs font-medium text-navy tabular-nums">Leaves ~{formatClock(e.expectedDepartT)}</span>
              )}
            </div>
            <div className="mt-0.5 truncate text-xs text-foreground/80">{e.location}</div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              Parked {formatDuration(e.durationSec)} · typical break point (team observation)
            </div>
          </div>
        </li>
      ))}
      {past.map((e) => (
        <EventItem key={e.id} e={e} />
      ))}
    </ul>
  );
}

function EventItem({ e, live }: { e: StationaryEvent; live?: boolean }) {
  return (
    <li className={live ? "rounded-xl border border-amber-200 bg-amber-50/70 p-3" : "rounded-xl border bg-white p-3"}>
      <div className="flex items-center gap-2">
        <OctagonPause className={live ? "size-4 text-amber-700" : "size-4 text-muted-foreground"} />
        <span className="text-sm font-medium text-navy">{e.vehicleId}</span>
        <span className="text-xs text-muted-foreground">Possible extended stop</span>
        <span className="ml-auto rounded-full border border-amber-300/60 bg-white px-1.5 py-px text-[10px] font-medium text-amber-800">
          Inferred
        </span>
      </div>
      <div className="mt-1.5 text-xs text-foreground/80">{e.location}</div>
      <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground tabular-nums">
        <span>{live ? "Stationary for" : "Lasted"} {formatDuration(e.durationSec)}</span>
        <span>Since {formatClock(e.startT)}</span>
        {!live && e.endT !== null && <span>Moved at {formatClock(e.endT)}</span>}
      </div>
      {live && <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">{e.basis}</p>}
    </li>
  );
}
