import type { Metadata } from "next";
import { AnalyticsView } from "@/components/analytics/analytics-view";

export const metadata: Metadata = { title: "Analytics · TrueTransit" };

export default function AnalyticsPage() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <AnalyticsView />
    </div>
  );
}
