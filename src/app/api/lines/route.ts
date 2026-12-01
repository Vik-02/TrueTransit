import { connection, type NextRequest } from "next/server";
import { catalogIndex, lineFeeds } from "@/services/lineFeeds";

/**
 * Line catalog. Without `id`: every selectable line (current TransLoc UTS routes + CAT
 * routes serving UVA), no geometry. With `?id=uts-68`: that line's shape and stops.
 * With `?all=1`: every line with geometry.
 */
export async function GET(request: NextRequest) {
  await connection();
  const feeds = lineFeeds();
  const params = request.nextUrl.searchParams;
  const id = params.get("id");
  // ?all=1: every line with its geometry and stops (the "All lines" map and trip planner).
  if (params.get("all")) return Response.json(await feeds.getCatalog());
  if (!id) return Response.json(catalogIndex(await feeds.getCatalog()));
  const line = await feeds.getLine(id);
  if (!line) return Response.json({ error: `Unknown line ${id}` }, { status: 404 });
  return Response.json(line);
}
