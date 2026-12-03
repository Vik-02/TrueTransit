"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, Map as MapIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useLive } from "@/lib/live/store";
import { formatClock, shortDay } from "@/lib/format";
import { GOLD_LINE_ID, type LineSummary } from "@/lib/lines";
import { ALL_LINES_ID, setSelectedLine, useLineCatalog, useSelectedLine } from "@/lib/line-selection";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** Shown until /api/lines answers, so the picker is never empty. */
const FALLBACK_LINES: LineSummary[] = [
  { id: GOLD_LINE_ID, agency: "uts", sourceRouteId: "67", name: "Gold Line", color: "#ffdd00" },
];

const BADGE = {
  live: { box: "border-emerald-200 bg-emerald-50 text-emerald-800", dot: "bg-emerald-500" },
  demo: { box: "border-amber-200 bg-amber-50 text-amber-800", dot: "bg-amber-500" },
  error: { box: "border-red-200 bg-red-50 text-red-800", dot: "bg-red-500" },
  neutral: { box: "border-slate-200 bg-slate-50 text-slate-700", dot: "bg-slate-400" },
};

const ALL_LINES: LineSummary = { id: ALL_LINES_ID, agency: "uts", sourceRouteId: "", name: "All lines", color: "#232d4b" };
const ALL_LINES_SWATCH = "conic-gradient(#ffdd00 0 25%, #0c8103 0 50%, #ff7300 0 75%, #752b8f 0)";

const lineLabel = (l: LineSummary) => (l.variant ? `${l.name} · ${l.variant}` : l.name);

export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="var(--navy)" />
      <path d="M8 22c3-9 13-3 16-12" fill="none" stroke="#fff" strokeOpacity=".35" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M8 22c3-9 13-3 16-12" fill="none" stroke="var(--orange)" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="5 22" />
      <circle cx="8" cy="22" r="2.6" fill="#fff" />
      <circle cx="24" cy="10" r="2.6" fill="var(--orange)" />
    </svg>
  );
}

const NAV = [
  { href: "/", label: "Map", icon: MapIcon },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
];

export function AppHeader() {
  const pathname = usePathname();
  const sim = useLive();
  const catalog = useLineCatalog();
  const lineId = useSelectedLine();
  const lines = catalog?.lines ?? FALLBACK_LINES;
  const isAll = lineId === ALL_LINES_ID;
  const current = isAll ? ALL_LINES : lines.find((l) => l.id === lineId);
  const isGold = lineId === GOLD_LINE_ID;
  const groups = [
    { label: "UVA UTS · live", items: lines.filter((l) => l.agency === "uts") },
    { label: "CAT · routes serving UVA", items: lines.filter((l) => l.agency === "cat") },
  ].filter((g) => g.items.length);
  const badge = isAll
    ? sim?.feed.connection === "error"
      ? {
          tone: "error" as const,
          label: "Feed offline",
          tip: `Can't reach the live bus feed: ${sim.feed.lastError ?? "unknown error"}. Retrying in the background. CAT timetables still work.`,
        }
      : {
          tone: "live" as const,
          label: "Live data",
          tip: "UVA bus positions are live; every UTS arrival time is TrueTransit's AI prediction (recorded trip history + neural network), not TransLoc's estimate. CAT times are the published timetable.",
        }
    : !isGold
    ? current?.agency === "cat"
      ? {
          tone: "neutral" as const,
          label: "Timetable",
          tip: "CAT arrival times are the published CAT schedule (static GTFS). CAT has no public live feed TrueTransit can read, so delays are not shown.",
        }
      : {
          tone: "live" as const,
          label: "AI ETAs",
          tip: "Arrival times are TrueTransit's own predictions: stop-to-stop times learned from recorded trips on this line, corrected by a neural network from live GPS. Only bus positions come from the unofficial feed behind UVA's public TransLoc tracker.",
        }
    : sim?.feed.connection === "live"
      ? {
          tone: "live" as const,
          label: "Live data",
          tip: "Bus positions come from the unofficial RideSystems feed behind UVA's public tracker. Arrival times are TrueTransit's model, learned from recorded Gold Line trips, not official UTS predictions.",
        }
      : sim?.feed.connection === "error"
        ? {
            tone: "error" as const,
            label: "Feed offline",
            tip: `Can't reach the live bus feed: ${sim.feed.lastError ?? "unknown error"}. Retrying in the background.`,
          }
        : {
            tone: "demo" as const,
            label: sim?.feed.connection === "reconnecting" ? "Reconnecting…" : "Connecting…",
            tip: "Waiting for the live bus feed. TrueTransit retries every few seconds.",
          };

  return (
    <header className="sticky top-0 z-[1100] flex h-14 shrink-0 items-center gap-3 border-b bg-white/95 px-3 backdrop-blur sm:gap-4 sm:px-5">
      <Link href="/" className="flex items-center gap-2.5 rounded-md focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none">
        <Logo className="size-8" />
        <div className="leading-tight">
          <div className="hidden text-[15px] font-semibold tracking-tight text-navy min-[420px]:block">TrueTransit</div>
          <div className="hidden text-[11px] text-muted-foreground sm:block">University of Virginia</div>
        </div>
      </Link>

      <div className="hidden h-6 w-px bg-border md:block" />

      <Select
        value={lineId}
        items={[ALL_LINES, ...lines, ...(current ? [] : [{ id: lineId, name: "Loading…" } as LineSummary])].map((l) => ({ value: l.id, label: lineLabel(l) }))}
        onValueChange={(v) => v !== null && setSelectedLine(String(v))}
      >
        <SelectTrigger size="sm" aria-label="Line" className="max-w-44 min-w-28 shrink bg-white sm:max-w-72">
          <span
            className="size-2.5 shrink-0 rounded-full ring-1 ring-black/10"
            style={{ background: isAll ? ALL_LINES_SWATCH : (current?.color ?? "#cbd5e1") }}
            aria-hidden
          />
          <span className="min-w-0 truncate">
            {current?.name ?? "Loading…"}
            {current?.variant && <span className="hidden text-muted-foreground lg:inline"> · {current.variant}</span>}
          </span>
        </SelectTrigger>
        <SelectContent className="max-h-[70dvh] min-w-64">
          <SelectGroup>
            <SelectItem value={ALL_LINES_ID}>
              <span className="size-2.5 shrink-0 rounded-full ring-1 ring-black/10" style={{ background: ALL_LINES_SWATCH }} aria-hidden />
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="font-medium">All lines</span>
                <span className="text-[11px] text-muted-foreground">Every stop · trip planner</span>
              </span>
            </SelectItem>
          </SelectGroup>
          {groups.map((g) => (
            <SelectGroup key={g.label}>
              <SelectLabel>{g.label}</SelectLabel>
              {g.items.map((l) => (
                <SelectItem key={l.id} value={l.id}>
                  <span className="size-2.5 shrink-0 rounded-full ring-1 ring-black/10" style={{ background: l.color }} aria-hidden />
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span>{l.name}</span>
                    {(l.variant || l.id === GOLD_LINE_ID) && (
                      <span className="text-[11px] text-muted-foreground">
                        {l.variant}
                        {l.id === GOLD_LINE_ID && <span className="font-medium text-orange-600">{l.variant ? " · " : ""}TrueTransit ETAs</span>}
                      </span>
                    )}
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>

      <nav className="ml-1 flex items-center gap-1" aria-label="Main">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex h-9 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none",
                active ? "text-navy" : "text-muted-foreground hover:bg-muted hover:text-navy",
              )}
            >
              <Icon className="size-4" />
              <span className="hidden sm:inline">{label}</span>
              {active && <span className="absolute inset-x-2 -bottom-[11px] h-0.5 rounded-full bg-orange" />}
            </Link>
          );
        })}
      </nav>

      <div className="ml-auto flex items-center gap-2 sm:gap-3">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className={cn(
                  "flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium whitespace-nowrap focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none",
                  BADGE[badge.tone].box,
                )}
              />
            }
          >
            <span className={cn("size-1.5 rounded-full", BADGE[badge.tone].dot)} aria-hidden />
            {badge.label}
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-64 text-left leading-snug">
            {badge.tip}
          </TooltipContent>
        </Tooltip>
        <div className={cn("hidden items-baseline gap-1.5 tabular-nums", isGold && "sm:flex")} aria-live="off">
          {sim ? (
            <>
              <span className="text-[11px] font-medium text-muted-foreground uppercase">
                {shortDay(sim.dayOfWeek)}
              </span>
              <span className="text-sm font-semibold text-navy">{formatClock(sim.t)}</span>
            </>
          ) : (
            <span className="h-4 w-24 animate-pulse rounded bg-muted" />
          )}
        </div>
      </div>
    </header>
  );
}
