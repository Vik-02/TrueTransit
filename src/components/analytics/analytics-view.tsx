"use client";

import { FlaskConical, Info, Radio, Target, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { route } from "@/lib/route";
import { useSim } from "@/lib/sim/store";
import { getController } from "@/lib/sim/store";
import { REPORT_CATEGORIES } from "@/lib/reports";
import { CONTEXT_MODEL } from "@/ai/eta/predictor";
import { formatClock, formatDuration } from "@/lib/format";
import evaluation from "@/data/evaluation.json";
import demoScenarios from "@/data/demo-scenarios.json";
import { ChartOrTable, CongestionChart, CORRIDOR_SERIES, HorizonChart, MODEL_SERIES } from "./charts";

type Kind = "eval" | "session" | "target";

const KIND: Record<Kind, { label: string; icon: typeof FlaskConical; cls: string }> = {
  eval: { label: "Model evaluation · synthetic data", icon: FlaskConical, cls: "border-violet-200 bg-violet-50 text-violet-800" },
  session: { label: "Simulated session", icon: Radio, cls: "border-amber-200 bg-amber-50 text-amber-800" },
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

const pctText = (v: number | null) => (v === null ? "—" : `${v > 0 ? "−" : "+"}${Math.abs(v).toFixed(1)}%`);
const lowerText = (v: number | null) => (v === null ? "—" : v >= 0 ? `${v.toFixed(1)}% lower error` : `${Math.abs(v).toFixed(1)}% higher error`);

export function AnalyticsView() {
  const sim = useSim();
  const o = evaluation.overall;

  const contextLosses = demoScenarios.rows
    .filter((r) => r.nnNoContext < r.nnContext)
    .map((r) => r.scenario.replace("Demo: ", "").replace(/^\+ /, "the ") + " scenario");
  const histWins = demoScenarios.rows
    .filter((r) => r.historical < Math.min(r.nnContext, r.nnNoContext))
    .map((r) => r.scenario.replace("Demo: ", "").replace(/^\+ /, "the ") + " scenario");
  const horizonData = evaluation.byHorizon.map((h) => ({ ...h, label: h.label.replace(" min", "") + " min" }));

  // Live (simulated) session accuracy from resolved predictions.
  const errs = sim?.onlineErrors ?? [];
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const sessNN = avg(errs.flatMap((e) => (e.nn === null ? [] : [e.nn])));
  const sessBase = avg(errs.map((e) => e.baseline));
  const sessNoCtx = avg(errs.flatMap((e) => (e.noCtx === null ? [] : [e.noCtx])));

  const allPreds = sim?.predictionsByStop.flat() ?? [];
  const conf = { high: 0, medium: 0, low: 0 };
  allPreds.forEach((p) => conf[p.confidence]++);
  const nnShare = allPreds.length ? allPreds.filter((p) => p.method === "neural-net").length / allPreds.length : 0;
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
            How well the Gold Line ETA models perform, and what the simulation is doing right now. Every figure is tagged
            with what kind of number it is.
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
          <span className="font-semibold">No real-world accuracy is claimed.</span> There is no live UTS GPS feed or real
          arrival history in this build. Model results come from {evaluation.dataset.testRuns} held-out{" "}
          <em>simulated</em> service windows ({evaluation.dataset.testSamples.toLocaleString()} predictions), split by run
          so no simulated trip appears in both training and testing.
        </p>
      </div>

      {/* KPI row */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          kind="eval"
          label="Neural net + context, test MAE"
          value={o.nnContextMae?.toFixed(2) ?? "—"}
          unit="min"
          sub={
            <>
              {lowerText(o.nnContextVsBaselinePct)} than the speed–distance baseline ({o.baselineMae?.toFixed(2)} min);{" "}
              {lowerText(o.nnContextVsHistoricalPct)} than historical averages ({o.historicalAvgMae?.toFixed(2)} min).
            </>
          }
        />
        <Stat
          kind="eval"
          label="Effect of contextual features"
          value={pctText(o.contextVsNoContextPct)}
          sub={
            <>
              MAE {o.nnNoContextMae?.toFixed(2)} → {o.nnContextMae?.toFixed(2)} min on the same test runs when traffic,
              weather, events and rider reports are added.
            </>
          }
        />
        <Stat
          kind="session"
          label="This session: prediction MAE"
          value={sessNN !== null ? sessNN.toFixed(2) : "—"}
          unit={sessNN !== null ? "min" : undefined}
          sub={
            errs.length ? (
              <>
                Baseline {sessBase?.toFixed(2)} min · no-context NN {sessNoCtx?.toFixed(2)} min · {errs.length.toLocaleString()} predictions
                checked against simulated arrivals.
              </>
            ) : (
              "Collecting… Predictions are scored when the bus actually reaches the stop (try 15× speed)."
            )
          }
        />
        <Stat
          kind="target"
          label="Error-reduction target"
          value=">60%"
          sub={
            <>
              Measured on synthetic data: {o.nnContextVsBaselinePct}% vs the speed–distance baseline, {o.nnContextVsHistoricalPct}% vs
              historical averages. Not validated on real UVA trips.
            </>
          }
        />
      </div>

      <Card
        kind="eval"
        title="Error by prediction horizon"
        description="Mean absolute error (minutes) on held-out simulated runs, grouped by how far ahead the arrival was. Lower is better."
      >
        <ChartOrTable
          legend={MODEL_SERIES}
          chart={<HorizonChart data={horizonData} />}
          table={
            <Table
              head={["Horizon", "Samples", ...MODEL_SERIES.map((s) => s.label)]}
              rows={horizonData.map((h) => [h.label, h.n.toLocaleString(), ...MODEL_SERIES.map((s) => fmt(h[s.key]))])}
            />
          }
        />
      </Card>

      <Card
        kind="eval"
        title="Does context help? Results by condition"
        description="Same held-out runs for both networks. A positive change means contextual inputs reduced error; negative means they hurt."
      >
        <Table
          head={["Condition", "Samples", "Baseline", "NN, no context", "NN + context", "Context change"]}
          rows={evaluation.byCondition.map((c) => [
            c.label,
            c.n.toLocaleString(),
            fmt(c.baselineMae),
            fmt(c.nnNoContextMae),
            fmt(c.nnContextMae),
            <span key="d" className={cn("font-medium", (c.contextVsNoContextPct ?? 0) >= 0 ? "text-emerald-700" : "text-red-700")}>
              {c.contextVsNoContextPct === null ? "—" : `${c.contextVsNoContextPct >= 0 ? "−" : "+"}${Math.abs(c.contextVsNoContextPct).toFixed(1)}% error`}
            </span>,
          ])}
        />
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          Architecture: {evaluation.model.architecture}. Calibrated 10–90% range covered{" "}
          {(evaluation.intervalCoverage10to90 * 100).toFixed(0)}% of test arrivals (target 80%). Trained{" "}
          {CONTEXT_MODEL ? CONTEXT_MODEL.training.trainedAt.slice(0, 10) : "—"} on{" "}
          {evaluation.dataset.trainSamples.toLocaleString()} synthetic samples. Re-run with <code className="rounded bg-muted px-1">npm run train</code>.
        </p>
      </Card>

      <Card
        kind="eval"
        title="Demo scenarios, scored the way the app scores them"
        description="Each row is a 2-hour simulated run of the exact presenter scenario: a prediction every 30 s for every stop, checked when the bus arrives. One scenario per row with four buses, so these are noisier than the held-out test above."
      >
        <Table
          head={["Scenario", "Predictions", "Baseline", "Historical avg", "NN, no context", "NN + context"]}
          rows={demoScenarios.rows.map((r) => {
            const best = Math.min(r.baseline, r.historical, r.nnNoContext, r.nnContext);
            const cell = (v: number) => (
              <span className={cn(v === best && "font-semibold text-navy")}>{v.toFixed(2)}</span>
            );
            return [r.scenario, r.n.toLocaleString(), cell(r.baseline), cell(r.historical), cell(r.nnNoContext), cell(r.nnContext)];
          })}
        />
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          Bold = lowest error in the row.{" "}
          {contextLosses.length
            ? `Contextual features do not win every scenario: the no-context network is more accurate in ${contextLosses.join("; ")}. We report this rather than hide it. `
            : "The context model has the lowest error of the two networks in every scenario. "}
          {histWins.length
            ? `The schedule-aware historical average beats both networks in ${histWins.join("; ")}. `
            : ""}
          Regenerate with{" "}
          <code className="rounded bg-muted px-1">npm run evaluate</code>.
        </p>
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card kind="session" title="Traffic impact over time" className="lg:col-span-2" description="Effective congestion index by corridor (0 = free flow, 1 = severe), including demo-triggered congestion and events.">
          {congestionData.length > 1 ? (
            <ChartOrTable
              legend={CORRIDOR_SERIES}
              chart={<CongestionChart data={congestionData} />}
              table={
                <Table
                  head={["Sim time", "Emmet St", "Massie Rd", "Grounds"]}
                  rows={congestionData.slice(-12).reverse().map((d) => [d.time, d.emmet.toFixed(2), d.massie.toFixed(2), d.grounds.toFixed(2)])}
                />
              }
            />
          ) : (
            <Empty>Recording… a point is added every 30 simulated seconds.</Empty>
          )}
        </Card>

        <Card kind="session" title="Live system health">
          <dl className="space-y-3 text-sm">
            <Metric label="Active shuttles" value={sim ? `${sim.vehicles.length} simulated` : "—"} />
            <Metric label="Mean GPS data age" value={freshness.length ? `${(freshness.reduce((a, b) => a + b, 0) / freshness.length).toFixed(1)} s` : "—"} />
            <Metric label="Oldest GPS fix" value={freshness.length ? `${Math.max(...freshness).toFixed(0)} s` : "—"} />
            <Metric label="ETAs from neural net" value={allPreds.length ? `${(nnShare * 100).toFixed(0)}%` : "—"} />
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
            <Empty>None yet. Use “Trigger extended stop” in the map&apos;s demo controls.</Empty>
          )}
        </Card>

        <Card
          kind="session"
          title="Rider reports"
          description="Stored only in this browser. Reports from the current session feed the model's “reports ahead” input for 20 simulated minutes."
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

function fmt(v: unknown) {
  return typeof v === "number" ? v.toFixed(2) : "—";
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

function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="-mx-1 overflow-x-auto">
      <table className="w-full min-w-[520px] text-left text-xs">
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
