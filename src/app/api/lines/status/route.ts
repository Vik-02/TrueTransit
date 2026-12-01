import { connection, type NextRequest } from "next/server";
import { lineFeeds } from "@/services/lineFeeds";

/**
 * Upcoming arrivals for every stop of a line (`?id=`): TransLoc's own estimates plus live
 * bus positions for UTS lines, or the published timetable for CAT lines.
 */
export async function GET(request: NextRequest) {
  await connection();
  const feeds = lineFeeds();
  const id = request.nextUrl.searchParams.get("id");
  const line = id ? await feeds.getLine(id) : null;
  if (!line) return Response.json({ error: `Unknown line ${id ?? ""}` }, { status: 404 });
  return Response.json(await feeds.getStatus(line));
}
