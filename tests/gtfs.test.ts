import { describe, expect, it } from "vitest";
import { extractRoute, extractServiceWindows, parseCsv, serviceStatus, type GoldSchedule } from "@/lib/gtfs";

/** GTFS import (UVA static feed via TransLoc) and service-hours status. */

const AT = (h: number, m = 0) => h * 3600 + m * 60;

// A tiny feed: a square loop A -> B -> C -> D (~ 222 m per side) on route R1.
const files: Record<string, string> = {
  "routes.txt": "route_id,agency_id,route_short_name,route_long_name\nR1,1,,Gold Line\nR2,1,,Silver Line\n",
  "trips.txt": "route_id,service_id,trip_id,shape_id\nR1,WK,T1,SH1\nR1,FR,T2,SH1\nR2,WK,T9,SH9\n",
  "stops.txt": [
    "stop_id,stop_code,stop_name,stop_desc,stop_lat,stop_lon",
    'S1,,"Stop A",,38.0000,-78.5000',
    "S2,,Stop B,,38.0000,-78.4975",
    "S3,,Stop C,,38.0020,-78.4975",
    "S4,,Stop D,,38.0020,-78.5000",
  ].join("\n"),
  "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT1,,,S3,1\nT1,,,S4,2\nT1,,,S1,3\nT1,,,S2,4\n",
  "shapes.txt": [
    "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence",
    "SH1,38.0020,-78.4975,1",
    "SH1,38.0020,-78.5000,2",
    "SH1,38.0000,-78.5000,3",
    "SH1,38.0000,-78.4975,4",
    "SH1,38.0020,-78.4975,5",
  ].join("\n"),
  "frequencies.txt": "trip_id,start_time,end_time,headway_secs\nT1,07:00:00,12:00:00,600\nT1,13:00:00,18:30:00,600\nT2,07:30:00,17:00:00,600\nT9,00:00:00,23:59:00,900\n",
  "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,0,0,0,20260801,20261211\nFR,0,0,0,0,1,0,0,20260801,20261211\n",
};

describe("parseCsv", () => {
  it("parses headers, quoted fields and CRLF line endings", () => {
    expect(parseCsv('a,b,c\r\n1,"x, y",3\r\n')).toEqual([{ a: "1", b: "x, y", c: "3" }]);
  });
});

describe("extractRoute", () => {
  const r = extractRoute(files, "R1", ["Stop A", "Stop B", "Stop C", "Stop D"]);

  it("uses the official stop coordinates in the app's stop order", () => {
    expect(r.stops.map((s) => s.name)).toEqual(["Stop A", "Stop B", "Stop C", "Stop D"]);
    expect(r.stops[1]).toMatchObject({ gtfsStopId: "S2", lat: 38.0, lon: -78.4975 });
  });

  it("rotates the shape to start at the first stop and measures stops along it", () => {
    expect(r.path[0]).toEqual([38.0, -78.5]);
    expect(r.stops[0].distanceAlongM).toBe(0);
    const d = r.stops.map((s) => s.distanceAlongM);
    for (let i = 1; i < d.length; i++) expect(d[i]).toBeGreaterThan(d[i - 1]);
    expect(r.lengthM).toBeGreaterThan(800);
    expect(r.lengthM).toBeLessThan(900);
  });

  it("closes the loop", () => {
    expect(r.path[r.path.length - 1]).toEqual(r.path[0]);
  });

  it("fails clearly when a stop is missing from the feed", () => {
    expect(() => extractRoute(files, "R1", ["Stop A", "Stop Z"])).toThrow(/Stop Z/);
  });
});

describe("service windows and status", () => {
  const schedule: GoldSchedule = extractServiceWindows(files, "R1");

  it("merges frequency blocks into service windows per service pattern", () => {
    expect(schedule.windows).toEqual([
      { serviceId: "FR", days: [5], startDate: "20260801", endDate: "20261211", start: AT(7, 30), end: AT(17) },
      { serviceId: "WK", days: [1, 2, 3, 4], startDate: "20260801", endDate: "20261211", start: AT(7), end: AT(18, 30) },
    ]);
  });

  it("reports in service during scheduled hours", () => {
    expect(serviceStatus(schedule, 2, AT(9), "20261103")).toMatchObject({ inService: true });
  });

  it("reports no service at night with the next scheduled start", () => {
    const s = serviceStatus(schedule, 3, AT(23), "20261104");
    expect(s.inService).toBe(false);
    expect(s.next).toEqual({ dayOfWeek: 4, start: AT(7), ymd: "20261105" });
  });

  it("finds the next service day across the weekend", () => {
    const s = serviceStatus(schedule, 5, AT(18), "20261106"); // Friday after service
    expect(s.inService).toBe(false);
    expect(s.next).toEqual({ dayOfWeek: 1, start: AT(7), ymd: "20261109" });
  });

  it("has no service outside the calendar's date range", () => {
    const s = serviceStatus(schedule, 2, AT(9), "20261215");
    expect(s.inService).toBe(false);
    expect(s.next).toBeNull();
  });
});
