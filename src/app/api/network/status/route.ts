import { connection } from "next/server";
import { lineFeeds } from "@/services/lineFeeds";

/**
 * Live state of the whole network: every UTS bus and TrueTransit's arrival predictions (as
 * runs), plus scheduled CAT trips for the next 2.5 hours. Used by the "All lines" view and
 * the trip planner.
 */
export async function GET() {
  await connection();
  return Response.json(await lineFeeds().getNetworkStatus());
}
