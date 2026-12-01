"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Megaphone } from "lucide-react";
import { cn } from "@/lib/utils";
import { route } from "@/lib/route";
import { getController } from "@/lib/live/store";
import type { Snapshot } from "@/lib/live/controller";
import { categorizeDescription, REPORT_CATEGORIES, type ReportCategory } from "@/lib/reports";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";

const NOT_SURE = "unknown";

export function ReportDialog({ sim, selectedStop }: { sim: Snapshot; selectedStop: number | null }) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<ReportCategory | null>(null);
  const [stop, setStop] = useState<string>(selectedStop === null ? NOT_SURE : String(selectedStop));
  const [vehicle, setVehicle] = useState<string>(NOT_SURE);
  const [description, setDescription] = useState("");

  const preview = category === "other" && description.trim() ? categorizeDescription(description) : null;

  const onOpenChange = (o: boolean) => {
    setOpen(o);
    if (o) {
      setStop(selectedStop === null ? NOT_SURE : String(selectedStop));
      setCategory(null);
      setVehicle(NOT_SURE);
      setDescription("");
    }
  };

  const submit = () => {
    if (!category) return;
    const report = getController().submitReport({
      category,
      stopIndex: stop === NOT_SURE ? null : Number(stop),
      vehicleId: vehicle === NOT_SURE ? null : vehicle,
      description,
    });
    setOpen(false);
    toast.success("Report received. Thank you.", {
      description:
        report.effectiveCategory !== report.category
          ? `Categorized locally as "${REPORT_CATEGORIES.find((c) => c.id === report.effectiveCategory)?.label}". Used in predictions for the next 20 min.`
          : "Nearby arrival predictions will factor it in for the next 20 minutes.",
    });
  };

  const stopItems = [{ value: NOT_SURE, label: "Not sure / between stops" }, ...route.stops.map((s) => ({ value: String(s.index), label: s.name }))];
  const vehicleItems = [{ value: NOT_SURE, label: "Not sure" }, ...sim.vehicles.map((v) => ({ value: v.id, label: `${v.label} (${v.id})` }))];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger
        render={
          <button
            type="button"
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-orange/30 bg-orange-50 px-3 py-2.5 text-sm font-medium text-orange-600 transition-colors hover:bg-orange/15 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          />
        }
      >
        <Megaphone className="size-4" />
        Report an issue
      </DialogTrigger>
      <DialogContent className="z-[1300] sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-navy">Report a shuttle issue</DialogTitle>
          <DialogDescription>Anonymous. We don&apos;t collect your name, email or location.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-navy">What&apos;s happening?</legend>
            <div role="radiogroup" className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {REPORT_CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="radio"
                  aria-checked={category === c.id}
                  onClick={() => setCategory(c.id)}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-left transition-colors focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none",
                    category === c.id ? "border-orange bg-orange-50" : "hover:bg-muted",
                    c.id === "other" && "sm:col-span-2",
                  )}
                >
                  <div className="text-sm font-medium text-navy">{c.label}</div>
                  <div className="text-xs text-muted-foreground">{c.hint}</div>
                </button>
              ))}
            </div>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Stop or location</Label>
              <Select items={stopItems} value={stop} onValueChange={(v) => setStop(String(v ?? NOT_SURE))}>
                <SelectTrigger className="w-full" aria-label="Stop or location">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent
                  side="bottom"
                  alignItemWithTrigger={false}
                  collisionAvoidance={{ side: "shift" }}
                  positionerClassName="z-[1400]"
                >
                  {stopItems.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Shuttle (optional)</Label>
              <Select items={vehicleItems} value={vehicle} onValueChange={(v) => setVehicle(String(v ?? NOT_SURE))}>
                <SelectTrigger className="w-full" aria-label="Shuttle">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent
                  side="bottom"
                  alignItemWithTrigger={false}
                  collisionAvoidance={{ side: "shift" }}
                  positionerClassName="z-[1400]"
                >
                  {vehicleItems.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="report-desc">
              Details <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Textarea
              id="report-desc"
              value={description}
              maxLength={280}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Bus has been parked at the stop for a while"
              className="min-h-20 resize-none"
            />
            <div className="flex justify-between text-[11px] text-muted-foreground">
              <span>{preview ? `Will be treated as: ${REPORT_CATEGORIES.find((c) => c.id === preview.category)?.label} (${preview.note.toLowerCase()})` : "Don't include personal information."}</span>
              <span className="tabular-nums">{description.length}/280</span>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!category} className="bg-orange text-white hover:bg-orange-600">
            Submit report
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
