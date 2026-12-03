import { describe, expect, it } from "vitest";
import {
  GOLD_LINE_ID,
  catFromGtfs,
  charlottesvilleNow,
  decodePolyline,
  nextDepartures,
  simplifyPath,
  textOn,
  utsLinesFromRideSystems,
  type CatSchedule,
} from "@/lib/lines";
import { LineFeeds, catStatus, parseRideSystemsArrivals } from "@/services/lineFeeds";
import utsSnapshot from "@/data/lines-uts.json";
import catLines from "@/data/lines-cat.json";

describe("decodePolyline", () => {
  it("decodes Google's reference example", () => {
    // https://developers.google.com/maps/documentation/utilities/polylinealgorithm
    expect(decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@")).toEqual([
      [38.5, -120.2],
      [40.7, -120.95],
      [43.252, -126.453],
    ]);
  });

  it("stops cleanly on truncated input", () => {
    expect(decodePolyline("_p~iF~ps|U_ulL")).toEqual([[38.5, -120.2]]);
  });
});

describe("simplifyPath", () => {
  it("drops collinear points and keeps corners", () => {
    const path: [number, number][] = [
      [38.03, -78.5],
      [38.031, -78.5],
      [38.032, -78.5],
      [38.032, -78.499],
    ];
    expect(simplifyPath(path)).toEqual([
      [38.03, -78.5],
      [38.032, -78.5],
      [38.032, -78.499],
    ]);
  });
});

const rsRoute = (over: Record<string, unknown>) => ({
  Description: "Green Line ",
  RouteID: 68,
  IsVisibleOnMap: true,
  MapLineColor: "#0C8103",
  InfoText: "Pre-6PM",
  Order: 2,
  EncodedPolyline: "_p~iF~ps|U_ulLnnqC",
  Stops: [
    { RouteStopID: 902, Name: "B stop", Latitude: 38.03, Longitude: -78.51, Order: 2 },
    { RouteStopID: 901, Name: "A stop", Latitude: 38.02, Longitude: -78.5, Order: 1 },
  ],
  ...over,
});

describe("utsLinesFromRideSystems", () => {
  it("keeps visible rider routes in map order with stops in order", () => {
    const lines = utsLinesFromRideSystems([
      rsRoute({}),
      rsRoute({ RouteID: 67, Description: "Gold Line", Order: 1, MapLineColor: "#ffdd00", InfoText: "" }),
      rsRoute({ RouteID: 33, Description: "Training - Please Ignore" }),
      rsRoute({ RouteID: 99, Description: "Hidden", IsVisibleOnMap: false }),
    ]);
    expect(lines.map((l) => l.id)).toEqual(["uts-67", "uts-68"]);
    const green = lines[1];
    expect(green).toMatchObject({ name: "Green Line", agency: "uts", sourceRouteId: "68", color: "#0c8103", variant: "Pre-6PM" });
    expect(green.stops.map((s) => s.id)).toEqual(["901", "902"]);
    expect(green.paths[0].length).toBe(2);
    expect(lines[0].variant).toBeUndefined();
  });

  it("rejects a non-array body", () => {
    expect(() => utsLinesFromRideSystems({ error: "nope" })).toThrow();
  });
});

// A tiny GTFS feed: route 7 passes a UVA stop, route 1 does not; route 7 runs weekdays
// with one after-midnight trip and a holiday removed.
const GTFS = {
  "routes.txt": "route_id,route_short_name,route_long_name,route_color,route_sort_order\n7,7,Emmet St,752B8F,7\n1,1,Woolen Mills,F47721,1\nTrolley,T,Trolley,086D38,12\n",
  "trips.txt":
    "route_id,service_id,trip_id,shape_id,trip_headsign,direction_id\n7,WK,t1,7A UVA Health/BRSC,Outbound,0\n7,WK,t2,7A UVA Health/BRSC,Outbound,0\n7,WK,t3,7A UVA Health/BRSC,Outbound,0\n1,WK,t4,1 PVCC,Outbound,0\n",
  "stop_times.txt":
    "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
    "t1,08:00:00,08:00:00,A,1\nt1,08:10:00,08:10:00,UVA,2\nt1,08:20:00,08:20:00,END,3\n" +
    "t2,09:00:00,09:00:00,A,1\nt2,09:10:00,09:10:00,UVA,2\nt2,09:20:00,09:20:00,END,3\n" +
    "t3,24:30:00,24:30:00,A,1\nt3,24:40:00,24:40:00,UVA,2\nt3,24:50:00,24:50:00,END,3\n" +
    "t4,08:00:00,08:00:00,FAR,1\nt4,08:30:00,08:30:00,FAR2,2\n",
  "stops.txt":
    "stop_id,stop_name,stop_lat,stop_lon\nA,Start,38.02,-78.50\nUVA,Emmet St at Massie Rd,38.04,-78.51\nEND,End,38.05,-78.52\nFAR,Far,37.9,-78.3\nFAR2,Far 2,37.91,-78.31\n",
  "shapes.txt":
    "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n7A UVA Health/BRSC,38.05,-78.52,3\n7A UVA Health/BRSC,38.02,-78.50,1\n7A UVA Health/BRSC,38.04,-78.51,2\n",
  "calendar.txt":
    "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20260101,20271231\n",
  "calendar_dates.txt": "service_id,date,exception_type\nWK,20261126,2\n",
};
const UVA_STOP: [number, number] = [38.0401, -78.5101];

describe("catFromGtfs", () => {
  const { lines, schedule } = catFromGtfs(GTFS, [UVA_STOP]);

  it("keeps only routes that serve UVA", () => {
    expect(lines.map((l) => l.id)).toEqual(["cat-7"]);
    expect(lines[0]).toMatchObject({ name: "Route 7", shortName: "7", variant: "Emmet St", color: "#752b8f" });
    expect(lines[0].stops.map((s) => s.id)).toEqual(["A", "UVA", "END"]);
    expect(lines[0].paths[0][0]).toEqual([38.02, -78.5]); // shape points sorted by sequence
  });

  it("can force-include a route", () => {
    expect(catFromGtfs(GTFS, [UVA_STOP], { include: ["1"] }).lines.map((l) => l.id)).toEqual(["cat-1", "cat-7"]);
  });

  it("schedules departures but not the drop-off-only last stop", () => {
    const mon = { ymd: "20261130", dayOfWeek: 1, sec: 0 };
    expect(nextDepartures(schedule, "7", "END", mon, 5)).toEqual([]);
    expect(nextDepartures(schedule, "7", "A", mon, 5).length).toBeGreaterThan(0);
    expect(schedule.routes["7"].headsigns).toEqual(["Outbound · UVA Health/BRSC"]);
    expect(schedule.routes["7"].patterns).toEqual([["A", "UVA", "END"]]);
    expect(schedule.routes["7"].trips).toHaveLength(3);
  });

  it("finds the next departures, including after-midnight trips and calendar exceptions", () => {
    // Monday 2026-11-30 08:05 → 08:10 and 09:10 today, then 00:40 tonight (24:40).
    const mon = { ymd: "20261130", dayOfWeek: 1, sec: 8 * 3600 + 5 * 60 };
    expect(nextDepartures(schedule, "7", "UVA", mon, 5).map((d) => d.sec)).toEqual([8 * 3600 + 600, 9 * 3600 + 600, 24 * 3600 + 2400, 86400 + 8 * 3600 + 600, 86400 + 9 * 3600 + 600]);
    // Just after midnight Tuesday: Monday's 24:40 trip is still ahead.
    const tueEarly = { ymd: "20261201", dayOfWeek: 2, sec: 20 * 60 };
    expect(nextDepartures(schedule, "7", "UVA", tueEarly, 1)[0].sec).toBe(40 * 60);
    // Thanksgiving (removed in calendar_dates) has no service; next is Friday.
    const thu = { ymd: "20261126", dayOfWeek: 4, sec: 7 * 3600 };
    expect(nextDepartures(schedule, "7", "UVA", thu, 1)[0].sec).toBe(86400 + 8 * 3600 + 600);
    // Friday night's 24:40 trip still counts at 00:20 Saturday; after it, no weekend service.
    expect(nextDepartures(schedule, "7", "UVA", { ymd: "20261205", dayOfWeek: 6, sec: 20 * 60 }, 1)[0].sec).toBe(40 * 60);
    expect(nextDepartures(schedule, "7", "UVA", { ymd: "20261205", dayOfWeek: 6, sec: 3600 }, 1)).toEqual([]);
  });

  it("catStatus turns departures into absolute times", () => {
    const now = Date.UTC(2026, 10, 30, 13, 5); // 08:05 EST, Monday
    const st = catStatus(lines[0], now, schedule as CatSchedule);
    expect(st.kind).toBe("schedule");
    expect(st.arrivals.UVA[0].at).toBe(now + 5 * 60_000);
    expect(st.arrivals.UVA[0].headsign).toMatch(/Outbound/);
    expect(st.arrivals.END).toBeUndefined();
  });
});

describe("charlottesvilleNow", () => {
  it("uses America/New_York local time", () => {
    expect(charlottesvilleNow(Date.UTC(2026, 10, 30, 13, 5))).toEqual({ ymd: "20261130", dayOfWeek: 1, sec: 8 * 3600 + 300 });
    expect(charlottesvilleNow(Date.UTC(2026, 6, 1, 3, 0))).toEqual({ ymd: "20260630", dayOfWeek: 2, sec: 23 * 3600 }); // EDT
  });
});

describe("parseRideSystemsArrivals", () => {
  it("anchors Seconds to the fetch time and skips departed / bad entries", () => {
    const at = 1_000_000;
    const out = parseRideSystemsArrivals(
      [
        { RouteId: 68, RouteStopId: 902, Times: [{ Seconds: 60, VehicleId: 38 }, { Seconds: 10, IsDeparted: true }, { Seconds: "x" }] },
        { RouteStopId: 903, Times: [] },
        { Times: [{ Seconds: 5 }] },
      ],
      at,
    );
    expect(out).toEqual([{ routeId: "68", stopId: "902", at: at + 60_000, vehicleId: "38" }]);
  });
});

describe("LineFeeds", () => {
  const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

  it("serves the bundled snapshot when TransLoc is unreachable, always with the Gold Line and CAT lines", async () => {
    const feeds = new LineFeeds({ env: {}, fetchImpl: () => Promise.reject(new Error("offline")) });
    const cat = await feeds.getCatalog();
    expect(cat.utsSource).toBe("snapshot");
    expect(cat.lines.some((l) => l.id === GOLD_LINE_ID)).toBe(true);
    expect(cat.lines.filter((l) => l.agency === "cat").length).toBe(catLines.lines.length);
  });

  it("uses the live TransLoc list when it includes the Gold Line", async () => {
    const live = [rsRoute({ RouteID: 67, Description: "Gold Line" }), rsRoute({ RouteID: 99, Description: "New Game Day Line" })];
    const feeds = new LineFeeds({ env: {}, fetchImpl: () => json(live) });
    const cat = await feeds.getCatalog();
    expect(cat.utsSource).toBe("transloc-live");
    expect(cat.lines.filter((l) => l.agency === "uts").map((l) => l.name)).toEqual(["Gold Line", "New Game Day Line"]);
  });

  it("makes no requests when live data is off", async () => {
    let calls = 0;
    const feeds = new LineFeeds({ env: { TRANSLOC_VEHICLES_URL: "off" }, fetchImpl: () => (calls++, json([])) });
    const cat = await feeds.getCatalog();
    expect(cat.lines.length).toBe(utsSnapshot.lines.length + catLines.lines.length);
    const status = await feeds.getStatus(cat.lines.find((l) => l.id === "uts-68")!);
    expect(status.status).toBe("disabled");
    expect(calls).toBe(0);
  });

  it("returns only this route's buses with TrueTransit ETAs, never TransLoc's estimates", async () => {
    const now = 1_796_000_000_000;
    const urls: string[] = [];
    const fetchImpl = (url: string) => {
      urls.push(url);
      return url.includes("GetMapVehiclePoints")
        ? json([
            { VehicleID: 22, Name: "12532", RouteID: 68, Latitude: 38.03, Longitude: -78.51, Seconds: 4, GroundSpeed: 10, Heading: 90, IsOnRoute: true },
            { VehicleID: 44, Name: "17632", RouteID: 67, Latitude: 38.04, Longitude: -78.5, Seconds: 3, GroundSpeed: 0, Heading: 0, IsOnRoute: true },
          ])
        : Promise.reject(new Error("no catalog"));
    };
    const seen: string[][] = [];
    const feeds = new LineFeeds({
      env: {},
      fetchImpl,
      now: () => now,
      predictor: (line, fixes, t) => {
        seen.push(fixes.map((f) => f.vehicleId));
        return [{ vehicleId: "22", stop: 0, stopId: line.stops[0].id, at: t + 90_000, method: "neural" }];
      },
    });
    const green = (await feeds.getCatalog()).lines.find((l) => l.id === "uts-68")!;
    const st = await feeds.getStatus(green);
    expect(st.status).toBe("live");
    expect(st.vehicles.map((v) => v.callName)).toEqual(["12532"]);
    expect(seen).toEqual([["22"]]);
    expect(st.arrivals[green.stops[0].id]).toEqual([{ at: now + 90_000, vehicleId: "22", source: "truetransit" }]);
    expect(urls.some((u) => u.includes("GetStopArrivalTimes"))).toBe(false);
  });
});

describe("bundled catalog", () => {
  it("has every UTS line TransLoc showed, with stops and a shape", () => {
    expect(utsSnapshot.lines.some((l) => l.id === GOLD_LINE_ID)).toBe(true);
    for (const l of [...utsSnapshot.lines, ...catLines.lines]) {
      expect(l.stops.length, l.id).toBeGreaterThan(0);
      expect(l.paths.length, l.id).toBeGreaterThan(0);
    }
  });

  it("includes the CAT routes that serve Grounds and UVA Health", () => {
    expect(catLines.lines.map((l) => l.id)).toEqual(expect.arrayContaining(["cat-7", "cat-Trolley"]));
  });
});

describe("textOn", () => {
  it("picks readable text for light and dark line colours", () => {
    expect(textOn("#ffdd00")).toBe("#1f2937");
    expect(textOn("#232d48")).toBe("#ffffff");
  });
});
