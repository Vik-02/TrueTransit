/**
 * Build the multi-line catalog: every UTS route on UVA's public TransLoc map, plus the
 * CAT routes that serve Grounds or UVA Health.
 *
 *   npm run import:lines
 *   npm run import:lines -- --cat path/to/GTFS.zip --uts path/to/routes.json   # local copies
 *
 * Writes:
 *   src/data/lines-uts.json      snapshot of the TransLoc route list (the server refreshes
 *                                it live every 10 min; this is the fallback)
 *   src/data/lines-cat.json      CAT line shapes + stops
 *   src/data/cat-schedule.json   CAT scheduled departures (served by /api/lines/arrivals)
 *
 * A CAT route is kept when one of its stops is within 200 m of a UTS stop.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import type { GtfsFiles } from "../src/lib/gtfs";
import { UTS_ROUTES_URL, catFromGtfs, utsLinesFromRideSystems, type LatLon } from "../src/lib/lines";

const CAT_GTFS_URL = "https://apps.charlottesville.gov/publicfiles/GTFS.zip";
const root = path.resolve(__dirname, "..");
const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function main() {
  const retrievedAt = new Date().toISOString();

  const utsLocal = arg("--uts");
  const utsBody = JSON.parse(utsLocal ? readFileSync(utsLocal, "utf8") : strFromU8(await download(UTS_ROUTES_URL)));
  const uts = utsLinesFromRideSystems(utsBody);
  writeFileSync(path.join(root, "src/data/lines-uts.json"), JSON.stringify({ retrievedAt, lines: uts }));
  console.log(`UTS: ${uts.length} lines`);
  for (const l of uts) console.log(`  ${l.id.padEnd(8)} ${l.name}${l.variant ? ` (${l.variant})` : ""} · ${l.stops.length} stops`);

  const catLocal = arg("--cat");
  const zip = unzipSync(catLocal ? new Uint8Array(readFileSync(catLocal)) : await download(CAT_GTFS_URL));
  const files: GtfsFiles = Object.fromEntries(Object.entries(zip).map(([n, d]) => [path.basename(n), strFromU8(d)]));
  const uvaStops: LatLon[] = uts.flatMap((l) => l.stops.map((s) => [s.lat, s.lon] as LatLon));
  const { lines: cat, schedule } = catFromGtfs(files, uvaStops);
  writeFileSync(path.join(root, "src/data/lines-cat.json"), JSON.stringify({ retrievedAt, source: CAT_GTFS_URL, lines: cat }));
  writeFileSync(
    path.join(root, "src/data/cat-schedule.json"),
    JSON.stringify({ ...schedule, source: `CAT static GTFS (${CAT_GTFS_URL})`, retrievedAt }),
  );
  console.log(`CAT: ${cat.length} lines relevant to UVA`);
  for (const l of cat) console.log(`  ${l.id.padEnd(12)} ${l.name}${l.variant ? ` (${l.variant})` : ""} · ${l.stops.length} stops`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
