import { cn } from "@/lib/utils";
import { SOURCE_LABEL, type DataSource } from "@/lib/context";
import type { Confidence, DelayStatus } from "@/ai/eta/predictor";

/** Small label that says where a value came from. Never says "live" for simulated data. */
export function SourceTag({ source, className }: { source: DataSource; className?: string }) {
  const external = source === "google-routes" || source === "open-meteo";
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-full border px-1.5 text-[10px] font-medium whitespace-nowrap",
        external
          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
          : source === "rider"
            ? "border-sky-200 bg-sky-50 text-sky-800"
            : source === "demo-control"
              ? "border-orange/30 bg-orange-50 text-orange-600"
              : "border-border bg-muted text-muted-foreground",
        className,
      )}
    >
      {external && <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />}
      {SOURCE_LABEL[source]}
    </span>
  );
}

export function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-2.5 flex items-center justify-between gap-2">
      <h2 className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{children}</h2>
      {action}
    </div>
  );
}

export function ConfidenceMeter({ level }: { level: Confidence }) {
  const bars = level === "high" ? 3 : level === "medium" ? 2 : 1;
  const color = level === "high" ? "bg-emerald-600" : level === "medium" ? "bg-amber-500" : "bg-red-500";
  return (
    <span className="inline-flex items-end gap-[2px]" aria-label={`${level} confidence`}>
      {[0, 1, 2].map((i) => (
        <span key={i} className={cn("w-[3px] rounded-sm", i < bars ? color : "bg-border")} style={{ height: 5 + i * 3 }} />
      ))}
    </span>
  );
}

export function DelayPill({ status, delaySec }: { status: DelayStatus; delaySec: number }) {
  const min = Math.round(delaySec / 60);
  const map = {
    "on-time": { label: "On time", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
    "minor-delay": { label: `~${min} min slower`, cls: "bg-amber-50 text-amber-800 border-amber-200" },
    delayed: { label: `Delayed ~${min} min`, cls: "bg-red-50 text-red-800 border-red-200" },
  }[status];
  return (
    <span className={cn("inline-flex h-5 items-center rounded-full border px-2 text-[11px] font-medium whitespace-nowrap", map.cls)}>
      {map.label}
    </span>
  );
}

export function Panel({ className, children }: { className?: string; children: React.ReactNode }) {
  return <section className={cn("rounded-xl border bg-card p-4", className)}>{children}</section>;
}
