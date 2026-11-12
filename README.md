# TrueTransit: UVA Gold Line MVP

TrueTransit is a shuttle-tracking web app for University of Virginia students. It shows the UTS **Gold Line** on an interactive map, simulated shuttles moving along the real route, and arrival predictions from a **small neural network** that uses contextual inputs (traffic, weather, campus events, rider reports) and GPS stop-pattern features.

> **Demo build.** Shuttle positions are a deterministic simulation; no live UTS vehicle feed is connected, and the UI never labels simulated data as live. The ETA model is trained and evaluated on **synthetic** simulated trips, not real UVA shuttle history.

---

## Quick start

Requires Node.js 20+ (built with Node 26 / npm 11).

```bash
npm install
npm run dev          # http://localhost:3000
```

No API keys are needed. Optional keys are described in [Environment variables](#environment-variables).

**Live buses (on by default).** The app reads real Gold Line positions from UVA's public live map feed with no setup. Outside service hours, or if the feed is down, it falls back to labelled simulated shuttles. To force the simulation (e.g. for a repeatable demo), put `TRANSLOC_VEHICLES_URL=off` in `.env.local`.

This is the **unofficial, undocumented** RideSystems feed behind UVA's public live map (uva.transloc.com). It has no published API or terms for third-party use, can change or stop without notice, and is used here at one request per 5 s per server. For anything beyond a class demo, ask UVA Parking & Transportation for official access. Route 67 is the Gold Line (it matches GTFS route `TL-67`; route 59 in the same feed is the Night Pilot). Arrival times are always TrueTransit's model, not official UTS predictions.

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run build && npm start` | Production build + server |
| `npm test` | Unit tests (route data, simulation, backprop gradient check, ETA behaviour, detection, reports) |
| `npm run train` | Regenerate synthetic data, train both networks, write weights + `src/data/evaluation.json` (~3 min) |
| `npm run train:quick` | Small smoke-test training run (~5 s). **Overwrites the shipped weights with weaker ones**, so re-run `npm run train` afterwards |
| `npm run evaluate` | Score the *saved* weights on unseen synthetic runs and on each demo scenario → `src/data/demo-scenarios.json` |
| `npm run evaluate:heldout` | Score the ETA engine on freshly simulated runs (unseen seeds) |
| `npm run import:gtfs` | Download UVA's static GTFS feed and refresh the Gold Line shape, stops and service hours (then `npm run train`) |
| `npm run coverage` | Tests plus a v8 coverage report for the Alpha modules (`coverage/`) |
| `npm run lint` | ESLint |

---

## What's in the app

**Map (`/`)**
- Leaflet + OpenStreetMap map of the Gold Line with the 28 official stops (including the current Scott Stadium detour), direction chevrons, driver break points, zoom and fit-to-route controls, and a legend.
- **Map source switch:** *TrueTransit (simulated)* or *Official live (TransLoc)*, which embeds the public UTS tracker page unmodified. Its buses are real; TrueTransit predictions are not applied to it.
- The simulation **starts at the current date and time in Charlottesville** (America/New_York), so the clock, weekday traffic patterns, driver-break quarter-hour marks and every ETA follow from "now". At 1× it keeps pace with real time while the tab is open; *Reset* restarts it from the current time. (The Analytics demo scenarios still use a fixed Tuesday 8:05 AM start so their scores are reproducible.)
- Four simulated shuttles (TransLoc showed four on the Gold Line on 2026-11-03) move smoothly along the route geometry (never teleporting), with acceleration, braking, stop dwell, **driver breaks** at the Barracks Road Shopping Center (McDonald's) stop and Hereford Dr @ Runk Dining Hall, and occasional GPS dropouts.
- **Stop details view** (`src/components/StopDetailsView.tsx`): select a stop (dropdown, map, or the *All stops · next bus* list) to see each shuttle's AI-corrected ETA as a live countdown, with status badges (**Driver Break Active**, **Delayed +Nm**, On time, Boarding), clock time, 10–90% range, confidence, stops away, GPS age, and notes (break point and expected departure, traffic, rider reports). Expand a card to see the neural-net, no-context-net, baseline, historical estimates and the break time included.
- **Live mode** (`src/services/translocPoller.ts`, `/api/vehicles`): by default the server polls the vehicle feed every 5 s (cached, with timeouts and backoff) and the app switches to **real Gold Line buses**: the map, countdowns and badges come from their GPS positions through the same ETA engine, and the header shows *Live data*. If no Gold Line bus has reported in the last 3 minutes (or the feed fails), it falls back to the simulation and says so. Set `TRANSLOC_VEHICLES_URL=off` to turn it off, or point it at another feed.
- **Conditions**: corridor traffic, current Charlottesville weather from Open-Meteo by default, campus events, rider reports. Each value is tagged with its source (Simulated / Demo control / Open-Meteo / Google Routes / Rider reports). Weather shows its observation time; if the provider is unavailable, the panel labels the simulated fallback and retries automatically.
- **Unusual stops**: possible extended stops detected from GPS movement history, always marked *Inferred*.
- **Report an issue**: anonymous rider reports (no personal info collected).
- **Demo controls** (bottom-left of the map on desktop, end of the panel on mobile): pause/resume, 1×/5×/15× speed, traffic congestion, JPJ Arena event, weather override (Clear / Rain; Live uses Open-Meteo), neural network on/off (shows the fallback), trigger extended stop, reset.

**Analytics (`/analytics`)**: held-out model evaluation (baseline vs. historical average vs. NN without context vs. NN with context), error by horizon, context ablation by condition, demo-scenario scores, live session accuracy, traffic over time, system health, extended-stop events, and rider reports. Every figure is tagged *Model evaluation · synthetic data*, *Simulated session*, or *Project target · hypothesis*.

---

## Route data: what is verified and what is not

| Item | Status | Source |
|---|---|---|
| **Stop names and order (28 stops, incl. detour)** | **Verified (official)** | Public UTS live tracker, [uva.transloc.com/routes/67/stops](https://uva.transloc.com/routes/67/stops) (route 67 = Gold Line), read 2026-11-03; matches the GTFS feed below |
| **Route shape (10.01 km loop)** | **Official** | UVA's static GTFS feed (route `TL-67`, shape `TL-67`), published via TransLoc and listed on [Transitland](https://www.transit.land/feeds/f-university~of~virginia). Imported with `npm run import:gtfs` |
| **All 28 stop coordinates** | **Official** | Same GTFS feed (`stops.txt`); every stop lies within 25 m of the shape. Replaced the earlier OpenStreetMap / hand-placed positions (largest corrections: JPJ West Entrance 156 m, Barracks Road Shopping Center 103 m) |
| **Scheduled service days and hours** | **Official schedule** | GTFS `calendar.txt` + `frequencies.txt` → `src/data/gold-schedule.json`: Mon–Fri 5:00 AM–5:55 PM through 2026-12-11. Outside those hours the app says there is no scheduled service and that the buses shown are a simulated demo. Holiday exceptions (`calendar_dates.txt`) are not applied; the feed's headway figures are not used because they don't look reliable |
| Gold Line exists; streets and destinations served | **Verified (official)** | UVA Parking & Transportation [transit routes page](https://parking.virginia.edu/transitroutes) and the 2025 *UTS Bus Book* PDF |
| Driver breaks | **Team observation** | Breaks at the Shopping Center (McDonald's) stop and Runk Dining Hall, leaving 5–10 min later, usually on :00/:15/:30/:45. Not a published UTS schedule |

The GTFS feed is a **schedule only**: it has no live vehicle positions, and Transitland lists no GTFS-Realtime feed for UVA. Live bus positions can come from the RideSystems feed behind UVA's public tracker (opt-in; see *Live buses* above). It is unofficial.

---

## ETA prediction engine

All of it lives in `src/ai/eta/`:

| File | Role |
|---|---|
| `observation.ts` | What a predictor may know: GPS fix history only (position, speed, stationary time, data age). The simulator's hidden state (planned dwell, hold length) is never used |
| `features.ts` | One feature builder shared by training, evaluation and the browser. **18 core features**: remaining distance, stops between, recent and instantaneous speed, route progress, historical segment travel time, time of day (sin/cos), weekend, stationary minutes, time stationary beyond normal (dwell, or past expected break departure), GPS data age, at-stop flag, baseline estimate, **remaining break time** (if parked at a break point), **breaks ahead** before the stop, and **expected wait at those breaks** (from the quarter-hour rule). **4 context features**: traffic ahead (distance-weighted congestion), precipitation, event exposure, and weighted recent rider reports on the path |
| `baseline.ts` | Speed–distance baseline: `remaining / recent speed + 20 s × intermediate stops − GPS age`, with a typical speed substituted when crawling. Also the **fallback** |
| `mlp.ts` | Feed-forward network inference (dense + ReLU), normalisation, model validation |
| `trainer.ts` | From-scratch training: He init, mini-batch backprop, Adam, Huber loss, early stopping. Gradient-checked in tests |
| `dataset.ts` | **Synthetic** data generator. Each run is an independent 75-min service window with random time of day, traffic incidents, network-wide jams, rain, arena events, extended holds, GPS dropouts and synthetic rider reports. Labels are the simulated bus's actual arrival time |
| `predictor.ts` | In-app inference: the **displayed ETA is the context network's output**. Also computes the no-context network (for the "context +x min" note), the baseline, a calibrated 10–90% range, confidence, and delay status. Falls back to the baseline (labelled "Fallback formula") if weights are missing/invalid, inference fails, or the demo switch is off |
| `../etaEngine.ts` | **ETA correction engine** (Issue #2): TransLoc fixes → route positions → observations → corrected ETAs. Detects driver breaks at Barracks Road and Runk ("Driver Break Active"), keeps the ETA from ending before the break does, adds "Delayed +Nm" badges, and scores itself on held-out runs |
| `models/*.json` | Trained weights for both networks + historical segment times |

**Evaluation protocol.** 400 synthetic runs (4 buses, 75-min windows, random conditions) are split **by run** into 70% train, 15% validation (early stopping and calibration), and 15% test, so no simulated trip contributes rows to more than one split. Both networks are scored on the same test runs. Pairs where the bus is already stopped at the target stop are not samples: the app shows "Boarding" there, and the bus's next arrival at that stop is a full lap later.

**How the network works.** It is a *correction model*: it predicts how far the actual travel time will differ from the schedule-aware typical time (historical segment times plus expected driver breaks), and the app adds that correction back. Break expectations are **fleet-aware**: using the other buses' GPS, a bus that reaches a break point behind another one can't take the same quarter-hour mark and leaves at least 6 min after it (a dispatcher-style assumption shared with the simulator).

**Current results** (held-out synthetic test, 60 runs, 108,000 predictions, MAE in minutes):

| Model | MAE |
|---|---|
| Speed–distance baseline (ignores driver breaks) | 7.05 |
| Historical average + expected breaks (schedule-like, fleet-aware) | 3.07 |
| Neural net, no context | 2.74 |
| Neural net + context (shown in app) | **2.56** |

- 64% lower error than the speed–distance baseline. Much of that comes from the baseline not knowing about driver breaks.
- 17% lower than the schedule-aware historical average, which is the fairer comparison.
- Contextual features cut error by 7% overall vs. the no-context network, and by 9–19% under heavy traffic, rain and arena events.
- The calibrated 10–90% range covered 79% of test arrivals.
- **Alpha target (MAE ≤ 2.0 min): not met overall.** It is met on 4 of 6 demo scenarios (default 1.60, congestion 1.69, arena event 1.65, extended stop 1.53; see the Analytics page) but not in rain (2.02) or with congestion + rain + a hold combined (2.51). Long horizons (20+ min, MAE 3.5) dominate the error: when no quarter-hour mark fits, break length is random, and that can't be predicted from GPS.

`npm run evaluate:heldout` scores the engine on freshly simulated runs with unseen seeds (2.35 min on 48 runs).

These numbers come from the simulator's assumptions; change those and the numbers change. They do **not** support or refute the 60% real-world hypothesis.

---

## Extended-stop detection

`src/ai/detection.ts` works from GPS movement history (stationary within 8 m):

- **Driver break:** parked at one of the two known break points and not later than 6 min past the expected departure. Shown as "Driver break · leaves ~10:45", labelled as a typical break point from team observation.
- **Possible extended stop:** stationary ≥150 s at an ordinary stop, ≥180 s away from a stop, or still parked at a break point more than 6 min after the expected departure.

Every event is `confirmed: false`. GPS alone cannot tell *why* a bus is parked, so nothing is labelled a confirmed driver break.

**Break departure rule** (`expectedLayoverDeparture` in `src/lib/route.ts`, shared by the simulator, the model and detection): leave on the first quarter-hour mark that is 4–12 min after arriving; if none falls in that window, leave after a typical 7.5-min rest. The simulator also keeps at least 6 min between two buses leaving the same break point.

## What "On time / slower / Delayed" means

Each arrival card compares the neural-network ETA with the **typical** trip from the bus's current position to the stop: the usual moving time between stops (historical averages from simulated runs) plus the expected driver breaks on the way. It is not the speed–distance formula, and UTS publishes no Gold Line timetable to compare against.

| Label | ETA vs typical |
|---|---|
| On time | up to 1.5 min longer (or faster) |
| ~N min slower | 1.5–4 min longer |
| Delayed ~N min | more than 4 min longer |

Hover the label in the app to see the typical time for that trip.

## Rider reports

Categories: delayed, did not stop, possible extended stop, crowded, other. A free-text "Other" report is categorised **locally** by keyword (no AI service). Reports are stored in the browser's `localStorage`. Reports from the current simulation session within the last 20 simulated minutes, on stops along a bus's path (or naming that bus), feed the network's `reportsAhead` input, weighted by category and age. The arrival card says when reports were factored in.

---

## Environment variables

Copy `.env.example` to `.env.local`. **All are optional.**

| Variable | Used by | Without it |
|---|---|---|
| `GOOGLE_MAPS_API_KEY` | `/api/traffic` (server only) | Traffic is a deterministic simulated time-of-day pattern, labelled *Simulated* |
| `TRANSLOC_VEHICLES_URL` | `/api/vehicles` (server only) | Uses UVA's public live map feed; set to `off` for simulated shuttles only |
| `TRANSLOC_ROUTE_IDS` | `/api/vehicles` | `67` (Gold Line) with the default feed |

**Google Routes API setup.** Create a key in Google Cloud Console, enable the **Routes API**, and restrict the key to that API (and to your server's IPs if possible). Never expose it with `NEXT_PUBLIC_`. The route calls `computeRoutes` three times (one per corridor) and caches for 5 minutes per server instance, i.e. about 860 calls per day per instance at most. Check current Google Maps Platform pricing and set a quota cap. Google's travel times describe **cars on nearby roads**: they are used only as a model input and are never drawn as or substituted for the shuttle route.

**Weather** comes from [Open-Meteo](https://open-meteo.com) (no API key required) and is applied by default. The dashboard requests a refresh every 10 minutes; the server also caches successful responses for 10 minutes and coalesces concurrent cache misses within a server process. If Open-Meteo is unavailable, the app uses simulated clear weather, labels it as simulated, and retries on the next refresh. The *Clear* and *Rain* demo controls override the live weather for repeatable demonstrations; selecting *Live* restores the Open-Meteo data.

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
  services/               external data ingestion: weather (Open-Meteo), traffic (Google Routes)
  ai/eta/                 features, baseline, MLP, trainer, dataset, predictor, trained weights
  ai/detection.ts         extended-stop / driver-break detection
  components/dashboard/   map, arrivals, conditions, alerts, demo controls, report dialog
  components/analytics/   analytics page and charts
  data/                   gold-line.json (route), gold-schedule.json (service hours), evaluation.json, demo-scenarios.json
  lib/route.ts            route geometry, stops, segments
  lib/gtfs.ts             UVA static GTFS parsing (route shape, stops, service hours)
  lib/context.ts          traffic / weather / event context + simulated patterns
  lib/sim/                deterministic engine, browser controller, React store
  lib/reports.ts          rider reports + local categorisation
scripts/                  train.ts, evaluate.ts, heldout.ts, import-gtfs.ts
tests/                    Vitest unit, integration and component tests (React Testing Library)
```

## Known limitations

- Live buses rely on an unofficial, undocumented feed (opt-in). Without it, or outside service, shuttle movement is simulated. In live mode the demo controls (traffic, weather, event) still feed the model's context inputs, but holds and speed only affect the simulation.
- The ETA model is trained only on synthetic data from this simulator. Its accuracy on real UTS buses is unknown, and it would need retraining on real GPS and arrival history.
- Gold Line only. Other routes appear in the selector but are disabled.
- Route, stops and service hours come from UVA's static GTFS schedule; re-run `npm run import:gtfs` when UTS changes the route. The schedule has no live positions.
- Rider reports live in one browser; there is no shared backend or moderation.
- Campus events are a demo toggle, not a real event feed.
