"use client";

import { Database, Info, Radio, Target, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { route } from "@/lib/route";
import { useLive } from "@/lib/live/store";
import { getController } from "@/lib/live/store";
import { REPORT_CATEGORIES } from "@/lib/reports";
import { formatClock, formatDuration } from "@/lib/format";
import { serviceClock } from "@/lib/service-clock";
import type { ModelScore } from "@/ai/eta/active-model";
import { ChartOrTable, CongestionChart, CORRIDOR_SERIES, MODEL_SERIES } from "./charts";

type Kind = "eval" | "session" | "target";

const KIND: Record<Kind, { label: string; icon: typeof Database; cls: string }> = {
  eval: { label: "Recorded trips · real data", icon: Database, cls: "border-violet-200 bg-violet-50 text-violet-800" },
  session: { label: "Live session", icon: Radio, cls: "border-emerald-200 bg-emerald-50 text-emerald-800" },
  target: { label: "Project target · hypothesis", icon: Target, cls: "border-orange/30 bg-orange-50 text-orange-600" },
};

function KindTag({ kind }: { kind: Kind }) {
  const k = KIND[kind];
  return (
    <span className={cn("inline-flex h-5 items-center gap-1 rounded-full border px-2 text-[10px] font-medium whitespace-nowrap", k.cls)}>
      <k.icon className="size-3" />
      {k.label}
    </span>
  );
}

function Card({ title, kind, children, className, description }: { title: string; kind: Kind; children: React.ReactNode; className?: string; description?: React.ReactNode }) {
  return (
    <section className={cn("rounded-xl border bg-white p-4 sm:p-5", className)}>
      <div className="mb-3 flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-navy">{title}</h2>
          {description && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>}
        </div>
        <KindTag kind={kind} />
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, unit, sub, kind }: { label: string; value: string; unit?: string; sub: React.ReactNode; kind: Kind }) {
  return (
    <div className="flex flex-col rounded-xl border bg-white p-4">
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
      </div>
      <div className="mt-2 flex items-baseline gap-1">
        <span className="text-[28px] leading-none font-semibold tracking-tight text-navy tabular-nums">{value}</span>
        {unit && <span className="text-sm text-muted-foreground">{unit}</span>}
      </div>
      <div className="mt-1.5 flex-1 text-xs leading-relaxed text-muted-foreground">{sub}</div>
      <div className="mt-3">
        <KindTag kind={kind} />
      </div>
    </div>
  );
}

const minText = (v: ModelScore | null | undefined) => (v ? v.maeMin.toFixed(2) : "—");
const whenText = (ms: number | null | undefined) => {
  if (!ms) return "—";
  const c = serviceClock(ms);
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  return `${days > 0 ? `${days}d ago, ` : ""}${formatClock(c.secondsOfDay)}`;
};

export function AnalyticsView() {
  const sim = useLive();
  const model = sim?.model;
  const status = model?.status ?? null;
  const metrics = model?.bundle.metrics ?? null;
  const table = model?.bundle.table;
  const scores = metrics?.scores;
  const shownScore = metrics ? (metrics.shown === "learned" ? scores?.learned : scores?.historical) : null;
  const gainVsSchedule =
    shownScore && scores?.schedule && scores.schedule.maeMin > 0 ? (1 - shownScore.maeMin / scores.schedule.maeMin) * 100 : null;
  const gainVsBaseline =
    shownScore && scores?.baseline && scores.baseline.maeMin > 0 ? (1 - shownScore.maeMin / scores.baseline.maeMin) * 100 : null;

  const scoreRows = MODEL_SERIES.map((m) => ({ ...m, score: scores?.[m.key] ?? null }));
  const maxMae = Math.max(0.01, ...scoreRows.map((r) => r.score?.maeMin ?? 0));

  const segmentRows = table
    ? route.stops.map((stop, i) => {
        const next = route.stops[(i + 1) % route.stops.length];
        const recorded = table.overall.meanSec[i];
        return { i, from: stop.name, to: next.name, schedule: table.schedule[i], recorded, trips: table.overall.weight[i], diff: recorded - table.schedule[i] };
      })
    : [];
  const recordedSegments = segmentRows.filter((r) => r.trips > 0).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

  const allPreds = sim?.predictionsByStop.flat() ?? [];
  const conf = { high: 0, medium: 0, low: 0 };
  allPreds.forEach((p) => conf[p.confidence]++);
  const learnedShare = allPreds.length ? allPreds.filter((p) => p.method === "learned").length / allPreds.length : 0;
  const freshness = sim?.vehicles.map((v) => v.obs?.freshnessSec ?? 0) ?? [];

  const congestionData = (sim?.history ?? []).map((h) => ({ time: formatClock(h.t), emmet: h.emmet, massie: h.massie, grounds: h.grounds }));
  const sessionReports = (sim?.reports ?? []).filter((r) => r.sessionId === sim?.sessionId);
  const reportCounts = REPORT_CATEGORIES.map((c) => ({ ...c, n: (sim?.reports ?? []).filter((r) => r.effectiveCategory === c.id).length }));
  const maxCount = Math.max(1, ...reportCounts.map((c) => c.n));

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight text-navy">Prediction analytics</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            How the Gold Line ETAs are learned from real trips, how accurate they are on recent arrivals, and what the live
            system is doing right now.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <KindTag kind="eval" />
          <KindTag kind="session" />
          <KindTag kind="target" />
        </div>
      </div>

      <div className="flex gap-2.5 rounded-xl border border-violet-200 bg-violet-50/60 p-3.5 text-xs leading-relaxed text-violet-950">
        <Info className="mt-0.5 size-4 shrink-0" />
        <p>
          <span className="font-semibold">How ETAs are made.</span> The server records when each Gold Line bus really reaches
          and leaves every stop (from the live TransLoc GPS feed), around the clock while it runs. Travel times start from
          UVA&apos;s published GTFS schedule and move toward the recorded times as trips accumulate. Every ~10 minutes a
          small network is retrained on recorded arrivals to correct the historical estimate. It is shown only when it beats
          history alone on the most recent arrivals, which it never saw in training.
          {status && !status.enabled && <span className="mt-1 block font-medium">Recording is off on this server: {status.reason}</span>}
          {model?.error && <span className="mt-1 block font-medium">Couldn&apos;t load the latest model ({model.error}); using the last one received.</span>}
        </p>
      </div>

      {/* KPI row */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          kind="eval"
          label="Recorded stop visits"
          value={status ? status.stopEvents.toLocaleString() : "—"}
          sub={
            status
              ? `${status.eventsLastHour} in the last hour. ${table?.recorded.segments.toLocaleString() ?? 0} stop-to-stop trips measured${table?.recorded.firstMs ? ` since ${new Date(table.recorded.firstMs).toLocaleDateString()}` : ""}.`
              : "Waiting for the server…"
          }
        />
        <Stat
          kind="eval"
          label="Recorded arrivals for training"
          value={status ? status.samples.toLocaleString() : "—"}
          sub={status ? `${status.samplesLastHour} in the last hour, ${status.openSamples} waiting for their bus to arrive.` : "Waiting for the server…"}
        />
        <Stat
          kind="eval"
          label={`Error of the shown ETA (${metrics?.shown === "learned" ? "learned" : "historical"})`}
          value={minText(shownScore)}
          unit={shownScore ? "min" : undefined}
          sub={
            shownScore ? (
              <>
                Mean absolute error on the latest {shownScore.n.toLocaleString()} recorded arrivals.
                {gainVsSchedule !== null && ` ${Math.abs(gainVsSchedule).toFixed(0)}% ${gainVsSchedule >= 0 ? "lower" : "higher"} than the published schedule.`}
              </>
            ) : (
              metrics?.note ?? "Not scored yet: needs recorded arrivals."
            )
          }
        />
        <Stat
          kind="target"
          label="Error-reduction target"
          value=">60%"
          sub={
            gainVsBaseline !== null
              ? `Now ${gainVsBaseline.toFixed(0)}% vs the speed–distance formula on recorded arrivals.`
              : "Scored against the speed–distance formula once enough arrivals are recorded."
          }
        />
      </div>

      <Card
        kind="eval"
        title="Accuracy on the most recent recorded arrivals"
        description="Mean absolute error (minutes) of each estimate on the same held-out arrivals: the newest 20% of recordings, never used to build the history or train the model. Lower is better."
      >
        {metrics && scores?.historical ? (
          <>
            <ul className="space-y-2">
              {scoreRows.map((r) => (
                <li key={r.key} className="grid grid-cols-[minmax(0,190px)_1fr_64px] items-center gap-3 text-xs">
                  <span className={cn("text-foreground/80", metrics.shown === r.key && "font-semibold text-navy")}>
                    {r.label}
                    {metrics.shown === r.key && <span className="ml-1.5 rounded bg-orange-50 px-1 py-px text-[10px] text-orange-600">shown</span>}
                  </span>
                  <span className="h-2.5 overflow-hidden rounded-full bg-muted">
                    {r.score && <span className="block h-full rounded-full" style={{ width: `${(r.score.maeMin / maxMae) * 100}%`, background: r.color }} />}
                  </span>
                  <span className="text-right font-medium text-navy tabular-nums">{r.score ? `${r.score.maeMin.toFixed(2)} min` : "—"}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              {metrics.note} Fitted {whenText(metrics.fittedAt)} on {metrics.trainSamples.toLocaleString()} training and{" "}
              {metrics.valSamples.toLocaleString()} held-out arrivals.
            </p>
          </>
        ) : (
          <Empty>{metrics?.note ?? "No recorded arrivals yet. Scores appear once the server has recorded enough Gold Line trips."}</Empty>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card
          kind="eval"
          className="lg:col-span-3"
          title="Recorded vs scheduled stop-to-stop times"
          description="Seconds from arriving at a stop to arriving at the next (at driver-break stops, from leaving). Recorded times are recency-weighted and start from the schedule, so segments with few trips stay close to it."
        >
          {recordedSegments.length ? (
            <Table
              head={["Segment", "Trips", "Schedule", "Recorded", "Difference"]}
              rows={recordedSegments.slice(0, 10).map((r) => [
                <span key="s" className="block max-w-64 truncate" title={`${r.from} → ${r.to}`}>
                  {r.from.replace(/^.*@ /, "")} → {r.to.replace(/^.*@ /, "")}
                </span>,
                r.trips.toFixed(0),
                `${r.schedule.toFixed(0)} s`,
                `${r.recorded.toFixed(0)} s`,
                <span key="d" className={cn("font-medium", r.diff > 0 ? "text-red-700" : "text-emerald-700")}>
                  {r.diff > 0 ? "+" : "−"}
                  {Math.abs(r.diff).toFixed(0)} s
                </span>,
              ])}
            />
          ) : (
            <Empty>No trips recorded yet: every segment uses UVA&apos;s published GTFS schedule.</Empty>
          )}
          {table && (
            <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
              {recordedSegments.length ? `Largest differences of ${recordedSegments.length} recorded segments. ` : ""}
              Scheduled loop {(table.schedule.reduce((a, b) => a + b, 0) / 60).toFixed(1)} min, recorded{" "}
              {(table.overall.meanSec.reduce((a, b) => a + b, 0) / 60).toFixed(1)} min (driver breaks excluded).
              {table.layovers.some((l) => l.n > 0) &&
                ` Median recorded breaks: ${table.layovers
                  .filter((l) => l.n > 0)
                  .map((l) => `${route.stops[l.stop].name.replace(/^.*@ /, "")} ${formatDuration(l.medianSec)} (${l.n})`)
                  .join(", ")}.`}{" "}
              Schedule source: {table.scheduleSource}.
            </p>
          )}
        </Card>

        <Card kind="session" className="lg:col-span-2" title="Continuous training" description="Each refit rebuilds the history table and keeps training the correction network from its last weights.">
          {status?.fitLog.length ? (
            <Table
              head={["When", "Arrivals", "History", "Learned", "Shown"]}
              rows={status.fitLog.slice(0, 8).map((f) => [
                whenText(f.at),
                f.samples.toLocaleString(),
                f.historicalMae === null ? "—" : f.historicalMae.toFixed(2),
                f.learnedMae === null ? "—" : f.learnedMae.toFixed(2),
                f.shown,
              ])}
              minWidth={360}
            />
          ) : (
            <Empty>{status?.fitting ? "Fitting now…" : "No refits yet on this server."}</Empty>
          )}
          <p className="mt-3 text-[11px] text-muted-foreground">
            {status?.dataDir ? `Data folder: ${status.dataDir}` : ""}
            {status?.lastFitError ? ` Last refit failed: ${status.lastFitError}` : ""}
          </p>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card kind="session" title="Traffic impact over time" className="lg:col-span-2" description="Effective congestion index by corridor (0 = free flow, 1 = severe), as fed to the model.">
          {congestionData.length > 1 ? (
            <ChartOrTable
              legend={CORRIDOR_SERIES}
              chart={<CongestionChart data={congestionData} />}
              table={
                <Table
                  head={["Time", "Emmet St", "Massie Rd", "Grounds"]}
                  rows={congestionData.slice(-12).reverse().map((d) => [d.time, d.emmet.toFixed(2), d.massie.toFixed(2), d.grounds.toFixed(2)])}
                />
              }
            />
          ) : (
            <Empty>Recording… a point is added every 30 seconds while this tab is open.</Empty>
          )}
        </Card>

        <Card kind="session" title="Live system health">
          <dl className="space-y-3 text-sm">
            <Metric label="Active shuttles" value={sim ? `${sim.vehicles.length} live` : "—"} />
            <Metric label="Mean GPS data age" value={freshness.length ? `${(freshness.reduce((a, b) => a + b, 0) / freshness.length).toFixed(1)} s` : "—"} />
            <Metric label="Oldest GPS fix" value={freshness.length ? `${Math.max(...freshness).toFixed(0)} s` : "—"} />
            <Metric label="ETAs from learned model" value={allPreds.length ? `${(learnedShare * 100).toFixed(0)}%` : "—"} />
          </dl>
          <div className="mt-4">
            <div className="mb-1.5 text-xs text-muted-foreground">Prediction confidence (all stops, now)</div>
            <div className="flex h-2.5 overflow-hidden rounded-full bg-muted">
              {(["high", "medium", "low"] as const).map((k) => (
                <div
                  key={k}
                  className={k === "high" ? "bg-emerald-600" : k === "medium" ? "bg-amber-400" : "bg-red-500"}
                  style={{ width: `${allPreds.length ? (conf[k] / allPreds.length) * 100 : 0}%` }}
                />
              ))}
            </div>
            <div className="mt-1.5 flex gap-3 text-[11px] text-muted-foreground tabular-nums">
              <span>High {conf.high}</span>
              <span>Medium {conf.medium}</span>
              <span>Low {conf.low}</span>
            </div>
          </div>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card kind="session" title="Extended-stop events" description="Inferred from GPS when a bus is stationary >2.5 min at a stop or >3 min elsewhere. Never confirmed as a driver break.">
          {sim && sim.extendedLog.length ? (
            <Table
              head={["Vehicle", "Location", "Duration", "Started", "Status"]}
              rows={sim.extendedLog.slice(0, 8).map((e) => [
                e.vehicleId,
                <span key="l" className="block max-w-48 truncate" title={e.location}>{e.location}</span>,
                formatDuration(e.durationSec),
                formatClock(e.startT),
                e.endT === null ? "Ongoing · inferred" : "Ended · inferred",
              ])}
            />
          ) : (
            <Empty>None detected this session.</Empty>
          )}
        </Card>

        <Card
          kind="session"
          title="Rider reports"
          description="Stored only in this browser. Reports on a bus's path in the last 20 minutes are shown on its arrival card; they don't change the ETA."
        >
          <ul className="space-y-1.5">
            {reportCounts.map((c) => (
              <li key={c.id} className="grid grid-cols-[150px_1fr_28px] items-center gap-3 text-xs">
                <span className="text-foreground/80">{c.label}</span>
                <span className="h-2 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full bg-navy" style={{ width: `${(c.n / maxCount) * 100}%` }} />
                </span>
                <span className="text-right font-medium text-navy tabular-nums">{c.n}</span>
              </li>
            ))}
          </ul>
          {sim && sim.reports.length > 0 ? (
            <>
              <ul className="mt-4 divide-y border-t text-xs">
                {sim.reports.slice(0, 5).map((r) => (
                  <li key={r.id} className="flex items-start gap-3 py-2">
                    <span className="w-14 shrink-0 text-muted-foreground tabular-nums">{formatClock(r.simT)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="font-medium text-navy">{REPORT_CATEGORIES.find((c) => c.id === r.effectiveCategory)?.label}</span>
                      <span className="text-muted-foreground"> · {r.stopIndex !== null ? route.stops[r.stopIndex].name : "Location not given"}</span>
                      {r.description && <span className="mt-0.5 block truncate text-muted-foreground">“{r.description}”</span>}
                      {r.categorizationNote && <span className="mt-0.5 block text-[11px] text-muted-foreground">Auto-categorized locally: {r.categorizationNote}</span>}
                    </span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">{r.sessionId === sim.sessionId ? "Active session" : "Earlier session"}</span>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => getController().clearReports()}
                className="mt-2 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-navy focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <Trash2 className="size-3.5" />
                Clear stored reports
              </button>
            </>
          ) : (
            <Empty className="mt-4">No reports yet. Use “Report an issue” on the map page.</Empty>
          )}
          <p className="mt-3 text-[11px] text-muted-foreground">{sessionReports.length} report(s) in the active session.</p>
        </Card>
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium text-navy tabular-nums">{value}</dd>
    </div>
  );
}

function Empty({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground", className)}>{children}</div>;
}

function Table({ head, rows, minWidth = 520 }: { head: string[]; rows: React.ReactNode[][]; minWidth?: number }) {
  return (
    <div className="-mx-1 overflow-x-auto">
      <table className="w-full text-left text-xs" style={{ minWidth }}>
        <thead>
          <tr className="border-b text-muted-foreground">
            {head.map((h, i) => (
              <th key={h} className={cn("px-1 py-2 font-medium", i > 0 && "text-right")}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((r, i) => (
            <tr key={i} className="border-b last:border-0">
              {r.map((c, j) => (
                <td key={j} className={cn("px-1 py-2", j === 0 ? "text-foreground/90" : "text-right text-foreground/80")}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
