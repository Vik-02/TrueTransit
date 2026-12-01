/**
 * Import the Gold Line from UVA's public static GTFS feed (published via TransLoc).
 *
 *   npm run import:gtfs                 # download the current feed
 *   npm run import:gtfs -- path/to.zip  # or use a local copy
 *
 * Writes:
 *   src/data/gold-line.json      official route shape + stop coordinates (stop names/order unchanged)
 *   src/data/gold-schedule.json  scheduled service days and hours
 *   src/data/gold-segment-prior.json  scheduled stop-to-stop times: the starting point of the
 *                                     ETA history table before real trips are recorded
 *
 * The feed is a schedule only; it has no live vehicle positions. Real arrival and
 * departure times are recorded by the running server (src/server/history/).
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { extractRoute, extractScheduledSegments, extractServiceWindows, type GtfsFiles } from "../src/lib/gtfs";

const FEED_URL = "https://uva.transloc.com/Secure/Admin/Reports/GTFSDownload.aspx";
const ROUTE_ID = process.env.GTFS_ROUTE_ID ?? "TL-67"; // Gold Line (TransLoc route 67)
const root = path.resolve(__dirname, "..");
const goldPath = path.join(root, "src/data/gold-line.json");

async function loadZip(): Promise<Uint8Array> {
  const local = process.argv[2];
  if (local) return new Uint8Array(readFileSync(local));
  const res = await fetch(FEED_URL, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`GTFS download failed: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function main() {
const zip = unzipSync(await loadZip());
const files: GtfsFiles = Object.fromEntries(Object.entries(zip).map(([name, data]) => [path.basename(name), strFromU8(data)]));
const retrievedAt = new Date().toISOString();

const gold = JSON.parse(readFileSync(goldPath, "utf8"));
const route = extractRoute(files, ROUTE_ID, gold.stops.map((s: { name: string }) => s.name));

let maxMove = 0;
gold.stops = gold.stops.map((s: Record<string, unknown>, i: number) => {
  const g = route.stops[i];
  const moved = Math.hypot(((s.lat as number) - g.lat) * 111_320, ((s.lon as number) - g.lon) * 111_320 * Math.cos((g.lat * Math.PI) / 180));
  maxMove = Math.max(maxMove, moved);
  console.log(`${String(Math.round(moved)).padStart(4)} m moved · ${String(g.offsetM).padStart(5)} m from shape · ${g.name}`);
  const { approximate: _a, ...rest } = s;
  void _a;
  return {
    ...rest,
    lat: g.lat,
    lon: g.lon,
    distanceAlongM: g.distanceAlongM,
    gtfsStopId: g.gtfsStopId,
    note: typeof s.note === "string" && /approximate/i.test(s.note) ? undefined : s.note,
  };
});
gold.path = route.path;
gold.lengthM = route.lengthM;
gold.meta = {
  ...gold.meta,
  geometrySource: `Official route shape ${route.shapeId} from UVA's static GTFS feed (route ${ROUTE_ID}), via TransLoc, retrieved ${retrievedAt.slice(0, 10)}.`,
  coordinateSource: `Stop coordinates from the same GTFS feed (stops.txt); all ${route.stops.length} stops official.`,
  gtfs: { url: FEED_URL, routeId: ROUTE_ID, shapeId: route.shapeId, retrievedAt, transitland: "https://www.transit.land/feeds/f-university~of~virginia" },
  retrievedAt,
};
writeFileSync(goldPath, JSON.stringify(gold));

const schedule = {
  ...extractServiceWindows(files, ROUTE_ID),
  source: `UVA static GTFS feed via TransLoc (${FEED_URL}); calendar.txt + frequencies.txt. Exceptions in calendar_dates.txt are not applied.`,
  retrievedAt,
};
writeFileSync(path.join(root, "src/data/gold-schedule.json"), JSON.stringify(schedule, null, 1));

const segments = extractScheduledSegments(files, ROUTE_ID, gold.stops, route.lengthM);
const prior = {
  ...segments,
  source: `Scheduled stop-to-stop times from UVA's static GTFS feed (stop_times.txt), retrieved ${retrievedAt.slice(0, 10)}`,
  retrievedAt,
};
writeFileSync(path.join(root, "src/data/gold-segment-prior.json"), JSON.stringify(prior, null, 1));
const timed = segments.basis.filter((b) => b === "gtfs-pair").length;
console.log(`Scheduled segments: ${timed}/${segments.basis.length} from timed GTFS stop pairs, rest from scheduled pace; loop ${(segments.meanSec.reduce((a, b) => a + b, 0) / 60).toFixed(1)} min`);

console.log(`\nRoute ${ROUTE_ID}: shape ${route.shapeId}, ${(route.lengthM / 1000).toFixed(2)} km, ${route.stops.length} stops (max move ${Math.round(maxMove)} m)`);
console.log("Service windows:", schedule.windows.map((w) => `${w.serviceId} days=${w.days.join("")} ${w.start / 3600}-${(w.end / 3600).toFixed(2)}h ${w.startDate}-${w.endDate}`).join("; "));
console.log("Wrote src/data/gold-line.json, src/data/gold-schedule.json and src/data/gold-segment-prior.json.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
