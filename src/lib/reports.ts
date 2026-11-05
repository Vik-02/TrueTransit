export type ReportCategory = "delayed" | "did-not-stop" | "extended-stop" | "crowded" | "other";

export const REPORT_CATEGORIES: { id: ReportCategory; label: string; hint: string }[] = [
  { id: "delayed", label: "Shuttle delayed", hint: "It's later than shown" },
  { id: "did-not-stop", label: "Shuttle did not stop", hint: "It passed my stop" },
  { id: "extended-stop", label: "Possible extended stop", hint: "It's been parked a while" },
  { id: "crowded", label: "Bus crowded", hint: "Hard to board" },
  { id: "other", label: "Other issue", hint: "Describe it briefly" },
];

export interface RiderReport {
  id: string;
  category: ReportCategory;
  /** Category the model uses: for "other", derived locally from the description. */
  effectiveCategory: ReportCategory;
  categorizationNote: string | null;
  stopIndex: number | null;
  vehicleId: string | null;
  description: string;
  /** Simulation clock (s after midnight) when submitted. */
  simT: number;
  /** Simulation session the report belongs to; reports only affect predictions in their own session. */
  sessionId: string;
  createdAt: string;
  source: "rider" | "synthetic";
}

/** How much each report category nudges the "reports ahead" model input. */
export const REPORT_WEIGHT: Record<ReportCategory, number> = {
  delayed: 1,
  "extended-stop": 1,
  "did-not-stop": 0.5,
  crowded: 0.4,
  other: 0.15,
};

/** Reports stop influencing predictions after this many simulated seconds. */
export const REPORT_TTL_SEC = 20 * 60;

const KEYWORDS: { category: ReportCategory; words: string[] }[] = [
  { category: "extended-stop", words: ["parked", "sitting", "idle", "idling", "break", "not moving", "stopped for", "waiting for driver", "hasn't moved", "hasnt moved"] },
  { category: "did-not-stop", words: ["didn't stop", "didnt stop", "did not stop", "passed", "skipped", "drove by", "drove past", "kept going"] },
  { category: "crowded", words: ["crowded", "full", "packed", "no room", "standing", "couldn't board", "couldnt board"] },
  { category: "delayed", words: ["late", "delay", "delayed", "slow", "traffic", "waiting", "stuck", "jam", "long time", "never came", "no bus"] },
];

/**
 * Local, transparent keyword categorization for free-text "Other issue" reports.
 * No external AI service is used.
 */
export function categorizeDescription(text: string): { category: ReportCategory; note: string } {
  const t = text.toLowerCase();
  for (const { category, words } of KEYWORDS) {
    const hit = words.find((w) => t.includes(w));
    if (hit) return { category, note: `Matched keyword "${hit}"` };
  }
  return { category: "other", note: "No keyword match; kept as Other" };
}

export function makeReport(input: {
  category: ReportCategory;
  stopIndex: number | null;
  vehicleId: string | null;
  description: string;
  simT: number;
  sessionId: string;
}): RiderReport {
  const description = input.description.trim().slice(0, 280);
  let effectiveCategory = input.category;
  let categorizationNote: string | null = null;
  if (input.category === "other" && description) {
    const c = categorizeDescription(description);
    effectiveCategory = c.category;
    categorizationNote = c.note;
  }
  return {
    id: `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    ...input,
    description,
    effectiveCategory,
    categorizationNote,
    createdAt: new Date().toISOString(),
    source: "rider",
  };
}
