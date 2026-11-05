"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, Map as MapIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useSim } from "@/lib/sim/store";
import { formatClock, shortDay } from "@/lib/format";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const ROUTES = [
  { value: "gold", label: "Gold Line", color: "var(--gold-line)", enabled: true },
  { value: "green", label: "Green Line", color: "#2f8f4e", enabled: false },
  { value: "orange", label: "Orange Line", color: "#e57200", enabled: false },
  { value: "silver", label: "Silver Line", color: "#9aa3b2", enabled: false },
  { value: "purple", label: "Purple Line", color: "#6d4fb3", enabled: false },
];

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
  const sim = useSim();

  return (
    <header className="sticky top-0 z-[1100] flex h-14 shrink-0 items-center gap-3 border-b bg-white/95 px-3 backdrop-blur sm:gap-4 sm:px-5">
      <Link href="/" className="flex items-center gap-2.5 rounded-md focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none">
        <Logo className="size-8" />
        <div className="leading-tight">
          <div className="text-[15px] font-semibold tracking-tight text-navy">TrueTransit</div>
          <div className="hidden text-[11px] text-muted-foreground sm:block">University of Virginia</div>
        </div>
      </Link>

      <div className="hidden h-6 w-px bg-border md:block" />

      <Select
        value="gold"
        items={ROUTES.map((r) => ({ value: r.value, label: r.label }))}
        onValueChange={() => {}}
      >
        <SelectTrigger size="sm" aria-label="Route" className="hidden min-w-36 bg-white md:flex">
          <span className="size-2.5 rounded-full bg-gold-line" aria-hidden />
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>UTS routes</SelectLabel>
            {ROUTES.map((r) => (
              <SelectItem key={r.value} value={r.value} disabled={!r.enabled}>
                <span className="size-2.5 rounded-full" style={{ background: r.color }} aria-hidden />
                {r.label}
                {!r.enabled && <span className="ml-auto pl-3 text-[11px] text-muted-foreground">Not in demo</span>}
              </SelectItem>
            ))}
          </SelectGroup>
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
                className={
                  sim?.mode === "live"
                    ? "flex h-7 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 text-xs font-medium text-emerald-800 focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none"
                    : "flex h-7 items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-800 focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none"
                }
              />
            }
          >
            <span className={sim?.mode === "live" ? "size-1.5 rounded-full bg-emerald-500" : "size-1.5 rounded-full bg-amber-500"} aria-hidden />
            {sim?.mode === "live" ? "Live data" : "Demo data"}
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-64 text-left leading-snug">
            {sim?.mode === "live"
              ? "Bus positions come from the unofficial RideSystems feed behind UVA's public tracker. Arrival times are TrueTransit's model, trained on simulated trips, not official UTS predictions."
              : "Shuttle positions and arrivals are simulated: no Gold Line bus is reporting on a configured live feed."}
          </TooltipContent>
        </Tooltip>
        <div className="hidden items-baseline gap-1.5 tabular-nums sm:flex" aria-live="off">
          {sim ? (
            <>
              <span className="text-[11px] font-medium text-muted-foreground uppercase">
                {sim.mode === "live" ? "Live" : "Sim"} · {shortDay(sim.dayOfWeek)}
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
