"use client";

import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,

  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { cn } from "@/lib/utils";

/** Model series colours, validated with the dataviz palette checker (CVD + normal-vision separation). */
export const MODEL_SERIES = [
  { key: "baselineMae", label: "Speed–distance baseline", color: "#2a78d6" },
  { key: "historicalAvgMae", label: "Historical avg. + breaks", color: "#1baf7a" },
  { key: "nnNoContextMae", label: "Neural net, no context", color: "#4a3aa7" },
  { key: "nnContextMae", label: "Neural net + context", color: "#e57200" },
] as const;

export const CORRIDOR_SERIES = [
  { key: "emmet", label: "Emmet St", color: "#2a78d6" },
  { key: "massie", label: "Massie Rd", color: "#e57200" },
  { key: "grounds", label: "Grounds roads", color: "#1baf7a" },
] as const;

const axisTick = { fontSize: 11, fill: "#5f6780" };

function ChartTooltip({
  active,
  payload,
  label,
  unit,
  digits = 2,
}: {
  active?: boolean;
  payload?: { name: string; value: number; color: string }[];
  label?: string | number;
  unit: string;
  digits?: number;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="min-w-44 rounded-lg border bg-white px-3 py-2 text-xs shadow-lg">
      <div className="mb-1.5 font-medium text-navy">{label}</div>
      {payload.map((p) => (
        <div key={p.name} className="flex items-center gap-2 py-0.5">
          <span className="size-2 rounded-sm" style={{ background: p.color }} />
          <span className="text-muted-foreground">{p.name}</span>
          <span className="ml-auto pl-3 font-medium text-navy tabular-nums">
            {typeof p.value === "number" ? p.value.toFixed(digits) : "—"} {unit}
          </span>
        </div>
      ))}
    </div>
  );
}

function LegendRow({ items }: { items: readonly { label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm" style={{ background: i.color }} />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

export function ChartOrTable({
  chart,
  table,
  legend,
}: {
  chart: React.ReactNode;
  table: React.ReactNode;
  legend?: readonly { label: string; color: string }[];
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {legend && <LegendRow items={legend} />}
        <div role="tablist" aria-label="View" className="ml-auto inline-flex h-7 rounded-md bg-muted p-0.5 text-[11px]">
          {(["chart", "table"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={cn(
                "rounded px-2 font-medium capitalize focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                view === v ? "bg-white text-navy shadow-sm" : "text-muted-foreground hover:text-navy",
              )}
            >
              {v}
            </button>
          ))}
        </div>
      </div>
      {view === "chart" ? chart : table}
    </div>
  );
}

export function HorizonChart({ data }: { data: Record<string, string | number | null>[] }) {
  return (
    <ResponsiveContainer width="100%" height={280}>
      <BarChart data={data} barGap={2} barCategoryGap="22%" margin={{ top: 18, right: 4, left: -12, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="#eceef2" />
        <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={{ stroke: "#d9dde5" }} />
        <YAxis tick={axisTick} tickLine={false} axisLine={false} unit=" m" width={52} />
        <Tooltip cursor={{ fill: "rgb(35 45 75 / 0.05)" }} content={<ChartTooltip unit="min MAE" />} />
        {MODEL_SERIES.map((s) => (
          <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} radius={[4, 4, 0, 0]} maxBarSize={22} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}

export function CongestionChart({ data }: { data: { time: string; emmet: number; massie: number; grounds: number }[] }) {
  return (
    <ResponsiveContainer width="100%" height={220}>
      <LineChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="#eceef2" />
        <XAxis dataKey="time" tick={axisTick} tickLine={false} axisLine={{ stroke: "#d9dde5" }} minTickGap={40} />
        <YAxis tick={axisTick} tickLine={false} axisLine={false} domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} width={52} />
        <Tooltip content={<ChartTooltip unit="" digits={2} />} cursor={{ stroke: "#9aa3b2", strokeDasharray: "3 3" }} />
        {CORRIDOR_SERIES.map((s) => (
          <Line key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: "#fff", strokeWidth: 2 }} isAnimationActive={false} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}
