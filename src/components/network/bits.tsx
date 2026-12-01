"use client";

import { cn } from "@/lib/utils";
import { textOn, type LineSummary } from "@/lib/lines";
import type { RunSource } from "@/lib/network";

/** A line's name on its own colour, e.g. a Gold "Gold Line" pill or a purple "7". */
export function LineBadge({ line, short, className }: { line: LineSummary; short?: boolean; className?: string }) {
  const label = short && line.shortName ? line.shortName : line.agency === "cat" && line.shortName ? `CAT ${line.shortName}` : line.name;
  return (
    <span
      className={cn("inline-flex h-5 max-w-full shrink-0 items-center truncate rounded-md px-1.5 text-[11px] font-semibold", className)}
      style={{ background: line.color, color: textOn(line.color) }}
      title={line.variant ? `${line.name} · ${line.variant}` : line.name}
    >
      {label}
    </span>
  );
}

const SOURCE: Record<RunSource, { label: string; cls: string; title: string }> = {
  truetransit: {
    label: "TrueTransit AI",
    cls: "border-orange/30 bg-orange-50 text-orange-700",
    title: "TrueTransit's ETA from recorded Gold Line trips and live GPS",
  },
  transloc: { label: "Live", cls: "border-emerald-200 bg-emerald-50 text-emerald-800", title: "TransLoc's live arrival estimate" },
  schedule: { label: "Scheduled", cls: "border-slate-200 bg-slate-50 text-slate-600", title: "Published CAT timetable (no live data)" },
};

export function SourcePill({ source }: { source: RunSource }) {
  const s = SOURCE[source];
  return (
    <span title={s.title} className={cn("inline-flex h-4.5 items-center rounded-full border px-1.5 text-[10px] font-medium whitespace-nowrap", s.cls)}>
      {s.label}
    </span>
  );
}

const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
export const formatAt = (ms: number) => clock.format(new Date(ms));

/** "Now", "4 min", "1 h 5 min". */
export function formatIn(ms: number): string {
  const sec = ms / 1000;
  if (sec < 30) return "Now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

export const formatDurationMin = (ms: number) => {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};
