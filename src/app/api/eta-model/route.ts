import { connection } from "next/server";
import { getHistoryService } from "@/server/history/service";

/**
 * The Gold Line ETA model the server has learned from recorded trips (history table,
 * learned correction once it has proven itself, error bands) plus the collector's status.
 * The browser fetches this every few minutes.
 */
export async function GET() {
  await connection(); // always run at request time, never at build
  const service = getHistoryService();
  // Normally started by instrumentation; start here too in case it was skipped.
  if (service.status.startedAt === null) void service.start();
  return Response.json({ model: service.getBundle(), status: service.status }, { headers: { "Cache-Control": "no-store" } });
}
