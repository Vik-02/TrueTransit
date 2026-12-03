# TrueTransit: live UVA buses

TrueTransit is a bus-tracking web app for University of Virginia students. Pick any line from the header: **every UTS route currently on UVA's TransLoc map** (Gold, Green, Orange, Silver, Night Pilot, Purple, lot shuttles…) plus the **CAT routes that serve Grounds or UVA Health** (4, 5, 6, 7, 8, 9 and the Trolley). **Every UTS line gets TrueTransit's own arrival predictions** built from **recorded departure and arrival times**: the server logs when every bus really reaches and leaves each stop, builds per-line stop-to-stop travel times from that history, and keeps retraining a neural network that corrects them from live GPS. TransLoc's own arrival estimates are not used anywhere. The **Gold Line** additionally gets the full TrueTransit view (driver-break detection, ranges, per-stop cards).

> **Live data only.** Bus positions come from the unofficial feed behind UVA's public TransLoc map; nothing on the map is simulated. ETAs start from the published schedule and move to recorded trip times as the server collects them (see [ETA prediction](#eta-prediction-from-recorded-history) and [All-lines ETAs](#all-lines-etas)). No public archive of UVA arrival history exists, so the app builds its own.

---

## Quick start

Requires Node.js 20+ (built with Node 26 / npm 11).

```bash
npm install
npm run dev          # http://localhost:3000
```

No API keys are needed. Optional keys are described in [Environment variables](#environment-variables).

**Live buses (on by default).** The app reads real bus positions from UVA's public live map feed with no setup. If the feed drops, the map says *Reconnecting…* and retries every 3 s (the last known positions stay up to 3 minutes). After about 30 s of failures it shows *Can't reach the live bus feed* and keeps retrying every 30 s in the background, and immediately when the browser comes back online. `TRANSLOC_VEHICLES_URL=off` turns live data off (the app then says so; there is no simulated fallback).

This is the **unofficial, undocumented** RideSystems feed behind UVA's public live map (uva.transloc.com). It has no published API or terms for third-party use, can change or stop without notice, and is used here at one request per 5 s per server. For anything beyond a class demo, ask UVA Parking & Transportation for official access. Route 67 is the Gold Line (it matches GTFS route `TL-67`; route 59 in the same feed is the Night Pilot). Arrival times are always TrueTransit's model, not official UTS predictions.

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run build && npm start` | Production build + server |
| `npm test` | Unit tests (route data, stop arrival detection, history table, collector, continuous learner, backprop gradient check, ETA behaviour, detection, reports) |
| `npm run import:lines` | Refresh the line catalog snapshot (TransLoc's route list) and the CAT lines + timetable from CAT's GTFS |
| `npm run import:gtfs` | Download UVA's static GTFS feed and refresh the Gold Line shape, stops, service hours and scheduled stop-to-stop times (`src/data/gold-segment-prior.json`) |
| `npm run coverage` | Tests plus a v8 coverage report for the Alpha modules (`coverage/`) |
| `npm run lint` | ESLint |

---

## What's in the app

**Map (`/`)**
- Leaflet + OpenStreetMap map of the Gold Line with the 28 official stops (including the current Scott Stadium detour), direction chevrons, driver break points, zoom and fit-to-route controls, and a legend.
- **All lines (default view)** (`src/components/network/`, `src/lib/network.ts`): every line on one map with live UTS buses.
  - **Stops & arrivals:** tap a stop (or search by stop or line name) to see every line that stops there and its next arrivals, plus nearby stops with their next bus. Stops shared by several lines are one station: the same TransLoc address, the same CAT stop, or stops within 20 m.
  - **Plan a trip:** start from a stop, your location, or a point tapped on the map; end at a stop or a map point. Lists direct rides and one-transfer trips (≤200 m walk between stops, ≥1 min to make the connection), walking up to 400–500 m to a stop, sorted by arrival time, with the legs drawn on the map. Times: TrueTransit's AI ETAs for every UTS line (a full loop at the line's scheduled pace is added when the bus passes your destination before your stop), CAT's timetable. Live state comes from `/api/network/status` every 10 s.
- **Line picker** (header): every UTS line TransLoc currently lists (the server re-reads TransLoc's route list every 10 min, falling back to the bundled snapshot `src/data/lines-uts.json`), plus CAT routes with a stop within 200 m of a UTS stop. The choice is remembered per browser.
  - **Gold Line (route 67):** the full TrueTransit view below.
  - **Other UTS lines:** route and stops from TransLoc, live buses, and **TrueTransit's** arrival predictions (`/api/lines/status`, see [All-lines ETAs](#all-lines-etas)).
  - **CAT lines:** route, stops and **scheduled** departures from CAT's GTFS (`src/data/cat-schedule.json`; weekday/Saturday service and holiday exceptions applied, Charlottesville local time). CAT has no public live feed we can read, so these are timetable times.
- Real Gold Line buses on the map from their GPS reports, with **driver breaks** recognised at the Barracks Road Shopping Center (McDonald's) stop and Hereford Dr @ Runk Dining Hall.
- **Stop details view** (`src/components/StopDetailsView.tsx`): select a stop (dropdown, map, or the *All stops · next bus* list) to see each shuttle's ETA as a live countdown, with status badges (**Driver Break Active**, **Delayed +Nm**, On time, Boarding), clock time, 10–90% range, confidence, stops away, GPS age, and notes (break point and expected departure, traffic, rider reports). Expand a card to compare the learned, historical, published-schedule and speed–distance estimates and the break time included. Tap the selected stop again (map or list) to deselect it and see the whole route.
- **Live feed** (`src/services/translocPoller.ts`, `/api/vehicles`, `src/lib/live/`): the server polls the vehicle feed every 5 s (cached, with timeouts and backoff); the browser polls `/api/vehicles` every 5 s and follows the reconnect policy in `src/lib/live/feed-state.ts`. If the feed is up but no Gold Line bus has reported in 3 minutes, the panel says so and shows the scheduled service hours.
- **Conditions**: corridor traffic, current Charlottesville weather from Open-Meteo, rider reports. Each value is tagged with its source (Estimate / Open-Meteo / Google Routes / Rider reports). Without a Google key, traffic is a typical time-of-day pattern tagged *Estimate*. If Open-Meteo is unavailable, weather shows *Unavailable* and the model assumes dry roads.
- **Unusual stops**: possible extended stops detected from GPS movement history, always marked *Inferred*.
- **Report an issue**: anonymous rider reports (no personal info collected).

**Analytics (`/analytics`)**: how much has been recorded, accuracy of each estimate (published schedule, recorded history, learned correction, speed–distance formula) on the most recent held-out recorded arrivals, recorded vs scheduled stop-to-stop times, recorded break lengths, the retraining log, traffic over time, system health, extended-stop events, and rider reports. Every figure is tagged *Recorded trips · real data*, *Live session*, or *Project target · hypothesis*.

---

## Route data: what is verified and what is not

| Item | Status | Source |
|---|---|---|
| **Stop names and order (28 stops, incl. detour)** | **Verified (official)** | Public UTS live tracker, [uva.transloc.com/routes/67/stops](https://uva.transloc.com/routes/67/stops) (route 67 = Gold Line), read 2026-11-03; matches the GTFS feed below |
| **Route shape (10.01 km loop)** | **Official** | UVA's static GTFS feed (route `TL-67`, shape `TL-67`), published via TransLoc and listed on [Transitland](https://www.transit.land/feeds/f-university~of~virginia). Imported with `npm run import:gtfs` |
| **All 28 stop coordinates** | **Official** | Same GTFS feed (`stops.txt`); every stop lies within 25 m of the shape. Replaced the earlier OpenStreetMap / hand-placed positions (largest corrections: JPJ West Entrance 156 m, Barracks Road Shopping Center 103 m) |
| **Scheduled service days and hours** | **Official schedule** | GTFS `calendar.txt` + `frequencies.txt` → `src/data/gold-schedule.json`: Mon–Fri 5:00 AM–5:55 PM through 2026-12-11. When no bus is reporting, the app says whether service is scheduled and when it next starts. Holiday exceptions (`calendar_dates.txt`) are not applied; the feed's headway figures are not used because they don't look reliable |
| Gold Line exists; streets and destinations served | **Verified (official)** | UVA Parking & Transportation [transit routes page](https://parking.virginia.edu/transitroutes) and the 2025 *UTS Bus Book* PDF |
| Driver breaks | **Team observation** | Breaks at the Shopping Center (McDonald's) stop and Runk Dining Hall, leaving 5–10 min later, usually on :00/:15/:30/:45. Not a published UTS schedule |

The GTFS feed is a **schedule only**: it has no live vehicle positions, and Transitland lists no GTFS-Realtime feed for UVA. Live bus positions can come from the RideSystems feed behind UVA's public tracker (opt-in; see *Live buses* above). It is unofficial.

---

## ETA prediction from recorded history

There is no public database of past UVA bus arrivals (UVA's GTFS on Transitland is a schedule only, and TransLoc's API is real-time only). So TrueTransit starts from the official schedule and builds its own history from the live feed.

**1. Starting point: the published schedule.** `npm run import:gtfs` reads the scheduled arrival/departure offsets in UVA's GTFS `stop_times.txt` and writes one scheduled time per Gold Line stop-to-stop segment (`src/data/gold-segment-prior.json`; 25 of 28 segments from timed GTFS stop pairs, the 3 detour segments from the line's scheduled pace × distance).

**2. Recording real trips (server, always on).** `src/instrumentation.ts` starts `src/server/history/service.ts` when the server starts. Whether or not anyone has the app open, it polls the Gold Line feed every 5 s (every 60 s when no bus is reporting) and:
- records each **stop visit**: when the bus entered and left a 60 m zone around the stop, interpolated between GPS reports (`src/ai/history/stop-events.ts`). Data gaps over 2 min and impossible jumps drop the visit rather than guess.
- records **labeled samples**: every minute, for each bus, a few stops ahead are picked and the bus's GPS state is held; when the bus reaches that stop, the real travel time becomes the label (`src/ai/history/collector.ts`).

Both go to append-only files in `data/history/` (git-ignored; `TRUETRANSIT_DATA_DIR` moves it). Stop visits are kept 180 days and samples the latest 60,000 (45 days).

**3. History table.** `src/ai/history/segment-table.ts` turns stop visits into stop-to-stop times per hour of day. Each estimate is recency-weighted (21-day half-life) and shrinks toward the schedule (worth 3 trips) or, per hour, toward the all-day value (worth 5), so a segment with few recordings stays close to the schedule. At the two **driver-break stops**, the recorded median rest replaces the quarter-hour rule once ≥8 rests are recorded and it has predicted them at least 10% better.

**4. Continuous training.** Every 10 min, if new data arrived, `src/ai/history/learner.ts`:
1. holds out the newest 20% of samples and rebuilds the history table from stop visits *before* them (so held-out trips are never in the history they're scored on);
2. scores the published schedule, the history table and the speed–distance formula on those held-out arrivals;
3. trains a small network (22 inputs → 32 → 16 → 1, `trainer.ts`, run in small steps so the server stays responsive) that corrects the historical estimate, continuing from the previous weights (fresh start daily);
4. ships the correction only if it beats history alone by ≥2% on the held-out arrivals; otherwise the app shows the historical estimate;
5. sets the 10–90% range from the held-out errors of whatever is shown.

The browser loads the result from `/api/eta-model` every 3 minutes (`src/ai/eta/active-model.ts`). Until anything is recorded, ETAs are the published schedule plus expected breaks, and the card says so.

| File | Role |
|---|---|
| `src/ai/eta/observation.ts` | GPS-only view of a bus: position, speed, stationary time, data age |
| `src/ai/eta/features.ts` | History lookups (segment times for the hour, break departures) and the learned model's **20 inputs**: distance, stops between, speeds, route progress, historical travel time, time of day, weekend, stationary/excess time, GPS age, at-stop, speed–distance estimate, break wait now/ahead, typical time, traffic ahead, precipitation |
| `src/ai/eta/predictor.ts` | Shown ETA = historical estimate (+ learned correction when shipped). Also schedule-only and speed–distance estimates, range, confidence, delay status |
| `src/ai/eta/baseline.ts` | Speed–distance formula: comparison and last-resort fallback |
| `src/ai/etaEngine.ts` | TransLoc fixes → route positions → observations → corrected ETAs; driver-break detection and badges |
| `src/ai/history/` | Stop-visit detection, history table, labeled samples, collector, learner (pure, unit-tested) |
| `src/server/history/` | Background service and on-disk store |

Rider reports are shown on arrival cards but are **not** a model input: they live in each rider's browser, so the server can't learn from them. Campus events have no live source and aren't an input either.

**Accuracy.** Real-world accuracy is measured continuously on the Analytics page. It needs a few service days of recordings before the numbers mean much (scoring starts at 300 recorded arrivals; the learned correction trains from 300 training samples).

## All-lines ETAs

Every UTS line (not just the Gold Line) gets TrueTransit's own predictions; TransLoc's `GetStopArrivalTimes` estimates are never requested. Code: `src/ai/network/` (pure, unit-tested in `tests/network_eta.test.ts`) and `src/server/network/service.ts` (started from `src/instrumentation.ts`).

1. **Geometry** (`geometry.ts`): each line's route shape and stop list become a loop with stops at known distances; GPS reports are projected onto it (staying on the right leg on out-and-back roads).
2. **Recording** (`tracker.ts`): every 5 s, for every bus on every UTS line, stop-zone entries/exits become stop visits, and every minute a few stops ahead are held as labeled samples until the bus really arrives. Saved to `data/history/network-events.ndjson` and `network-samples.ndjson`.
3. **History table per line** (`model.ts`): stop-to-stop times start from the line's published schedule (`SecondsToNextStop` in the route list) and move toward recorded times (recency-weighted, per hour of day), same scheme as the Gold Line.
4. **Neural network, shared by all lines**: 15 inputs (history ETA, schedule ETA, distance, stops ahead, lap length, speeds, time stopped, GPS age, time of day, weekend, rain, the line's pace over the last 30 min, at-stop) → 32 → 16 → 1, predicting a correction to the history ETA. Retrained every 10 min when new data arrives, on recorded trips from every line plus the Gold Line's recorded trips. The correction is bounded (−40% / +60% of the history ETA).
5. **Per-line gate**: a line's ETAs use the network only once it has trained on ≥30 of that line's own trips and beats the history table on that line's newest held-out trips. Until then the line shows its history table, and the line page says which one is in use.

## Extended-stop detection

`src/ai/detection.ts` works from GPS movement history (stationary within 8 m):

- **Driver break:** parked at one of the two known break points and not later than 6 min past the expected departure. Shown as "Driver break · leaves ~10:45", labelled as a typical break point from team observation.
- **Possible extended stop:** stationary ≥150 s at an ordinary stop, ≥180 s away from a stop, or still parked at a break point more than 6 min after the expected departure.

Every event is `confirmed: false`. GPS alone cannot tell *why* a bus is parked, so nothing is labelled a confirmed driver break.

**Break departure rule** (`expectedLayoverDeparture` in `src/lib/route.ts`): leave on the first quarter-hour mark that is 4–12 min after arriving; if none falls in that window, leave after a typical 7.5-min rest. Buses leave the same break point at least 6 min apart. ETAs switch to the **recorded** median rest at a break stop once it has predicted recorded departures better (see above).

## What "On time / slower / Delayed" means

Each arrival card compares the shown ETA with the **typical** trip from the bus's current position to the stop: recorded stop-to-stop times for this hour plus the expected driver breaks on the way. With no learned correction shipped, the shown ETA *is* the typical trip, so the card says On time unless a bus is held past its expected break departure. It is not the speed–distance formula, and UTS publishes no Gold Line timetable to compare against.

| Label | ETA vs typical |
|---|---|
| On time | up to 1.5 min longer (or faster) |
| ~N min slower | 1.5–4 min longer |
| Delayed ~N min | more than 4 min longer |

Hover the label in the app to see the typical time for that trip.

## Rider reports

Categories: delayed, did not stop, possible extended stop, crowded, other. A free-text "Other" report is categorised **locally** by keyword (no AI service). Reports are stored in the browser's `localStorage`. Reports from the current browser session within the last 20 minutes, on stops along a bus's path (or naming that bus), feed the network's `reportsAhead` input, weighted by category and age. The arrival card says when reports were factored in.

---

## Environment variables

Copy `.env.example` to `.env.local`. **All are optional.**

| Variable | Used by | Without it |
|---|---|---|
| `GOOGLE_MAPS_API_KEY` | `/api/traffic` (server only) | Traffic is a typical time-of-day pattern, labelled *Estimate* |
| `TRANSLOC_VEHICLES_URL` | `/api/vehicles` (server only) | Uses UVA's public live map feed; `off` turns live data off (no buses shown) |
| `TRANSLOC_ROUTE_IDS` | `/api/vehicles` | `67` (Gold Line) with the default feed |

**Google Routes API setup.** Create a key in Google Cloud Console, enable the **Routes API**, and restrict the key to that API (and to your server's IPs if possible). Never expose it with `NEXT_PUBLIC_`. The route calls `computeRoutes` three times (one per corridor) and caches for 5 minutes per server instance, i.e. about 860 calls per day per instance at most. Check current Google Maps Platform pricing and set a quota cap. Google's travel times describe **cars on nearby roads**: they are used only as a model input and are never drawn as or substituted for the shuttle route.

**Weather** comes from [Open-Meteo](https://open-meteo.com) (no API key required) and is applied by default. The dashboard requests a refresh every 10 minutes; the server also caches successful responses for 10 minutes and coalesces concurrent cache misses within a server process. If Open-Meteo is unavailable, the panel shows *Unavailable*, the model assumes dry roads, and the app retries on the next refresh.

The free Open-Meteo API is intended for **non-commercial use**, is limited to 10,000 calls per day, and has no uptime guarantee. The app's server-side cache reduces upstream traffic, but the in-memory cache is per server process and may be reset by restarts or multiplied across instances. Open-Meteo data is provided under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); provide attribution to Open-Meteo and indicate modifications where applicable. Review Open-Meteo's current [pricing and usage terms](https://open-meteo.com/en/pricing) before deploying beyond a class/demo project.

## Deploying to Vercel

1. Push the repo to GitHub and import it in Vercel (framework preset: Next.js).
2. Optionally add `GOOGLE_MAPS_API_KEY` under Project → Settings → Environment Variables.
3. Deploy. No database is needed; trained weights ship in the repo.

Map tiles come from the public OpenStreetMap tile server. Its [usage policy](https://operations.osmfoundation.org/policies/tiles/) suits a demo. For real traffic, switch to a commercial tile provider.

---

## Project structure

```
src/
  app/                    pages (/, /analytics) and thin API route handlers
  services/               external data: vehicles (TransLoc), line catalog + arrivals (lineFeeds.ts), weather, traffic
  ai/eta/                 features, baseline, MLP, trainer, dataset, predictor, trained weights
  ai/detection.ts         extended-stop / driver-break detection
  components/dashboard/   Gold Line map, arrivals, conditions, alerts, report dialog
  components/lines/       generic line view (other UTS lines, CAT lines)
  components/analytics/   analytics page and charts
  data/                   lines-uts.json, lines-cat.json, cat-schedule.json (line catalog), gold-line.json (route), gold-schedule.json (service hours), gold-segment-prior.json (scheduled stop-to-stop times)
  lib/route.ts            route geometry, stops, segments
  lib/gtfs.ts             UVA static GTFS parsing (route shape, stops, service hours)
  lib/lines.ts            line catalog parsing (TransLoc route list, CAT GTFS) and timetable lookups
  lib/context.ts          traffic / weather / event context + typical patterns
  lib/live/               browser controller for the live Gold Line feed, reconnect policy, React store
  ai/history/             stop-visit detection, history table, collector, continuous learner
  server/history/         background recording + retraining service, on-disk store (data/history/)
  lib/sim/                legacy simulator (types and unit tests only; not used for predictions)
  lib/reports.ts          rider reports + local categorisation
scripts/                  import-gtfs.ts, import-lines.ts
tests/                    Vitest unit, integration and component tests (React Testing Library)
```

## Known limitations

- Live buses rely on an unofficial, undocumented feed. If it changes or stops, the app shows the outage; it never falls back to fake buses.
- ETA history is recorded by the running server only. A fresh deployment starts from the published schedule, and recording needs a long-running Node server (not serverless) with a writable `data/history/` folder.
- Stop arrival times come from GPS reports every ~5 s, interpolated; a stop visit with a report gap over 2 minutes is dropped.
- Every UTS line uses TrueTransit's ETAs; on a line with few recorded trips they stay close to the published schedule until the history and the network catch up. CAT lines show the published timetable (no CAT live data).
- Route, stops and service hours come from UVA's static GTFS schedule; re-run `npm run import:gtfs` when UTS changes the route. The schedule has no live positions.
- Rider reports live in one browser; there is no shared backend or moderation.
- There is no campus-event feed, so events don't affect ETAs.
