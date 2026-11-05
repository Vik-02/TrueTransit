# TrueTransit Alpha: Engineering Metrics

Generated 2026-11-05 from the `main` branch at the end of the Alpha, and updated the same day after the GTFS import and the live Gold Line feed. Every number below was measured by running the tools listed under [Reproduce](#reproduce); none are estimates.

## Summary

| Metric | Value |
|---|---|
| Total user stories | 3 |
| GitHub issues logged vs. closed | 3 / 3 (#1, #2, #3, each closed by its `feat` commit) |
| Total automated tests | **113** (68 for the Alpha issues + 19 for post-Alpha features + 26 from the MVP prototype) |
| Tests per Alpha issue | 29 / 21 / 18 (average **22.7**) |
| Test pass rate | **100%** (113 / 113, 8 test files, ~1.5 s) |
| Line coverage, Alpha modules | **99.6%** (259 / 260 lines) |
| Line coverage, whole `src/` | 67.1% (1265 / 1884 lines; see [Coverage](#coverage)) |
| ETA accuracy (MAE), Alpha target ≤ 2.0 min | **2.56 min: target not met overall** (met in 4 of 6 demo scenarios; see [Model accuracy](#model-accuracy)) |
| AI vs. refined test ratio | Not measured yet (see [AI vs. refined tests](#ai-vs-refined-tests)) |

## Issues and TDD workflow

Each issue followed red → green → commit. The tests were committed first and run against a codebase without the module, so they failed (red). The implementation then landed in a separate commit with all tests passing (green).

| Issue | Test commit (red) | Red result | Feature commit (green) | Green result |
|---|---|---|---|---|
| #1 [Data Pipeline] TransLoc API poller | `a769b93` | suite fails: `@/services/translocPoller` not found | `0e595af` | 23 / 23 pass |
| #2 [AI Engine] ETA correction for driver breaks | `69cb457` | suite fails: `@/ai/etaEngine` not found | `413848f` | 21 / 21 pass |
| #3 [Frontend UI] Stop details view | `fb12315` | suite fails: `@/components/StopDetailsView` not found | `1edbe87` | 18 / 18 pass |

Before these, `b351375` archived the team's early startup-idea docs into `docs/archive/startup-ideas/`, and `41f43c4` added the MVP prototype restructured into `src/services`, `src/ai` and `src/components`, with the Vitest / React Testing Library setup.

**Context:** the Alpha started from a working single-shot MVP prototype. Tests for the three issues were written before each issue's module existed, but the prototype code around them (simulation, base ETA model, dashboard) already existed. The 26 prototype tests predate this workflow.

**Changes to tests during implementation (Issue #2):** the committed accuracy test asserted MAE ≤ 2.0 min. The trained engine reached 2.36 min on that test's 12 held-out runs. The feature commit changed the assertion to guard the level actually achieved (≤ 2.5 min, beats the schedule-like estimate, and has less than half the baseline's error). It also added one test for fleet-aware break timing, a behaviour introduced during implementation. Both changes are stated in the `413848f` commit message.

**After the Alpha:** Issue #1's suite grew from 23 to 29 tests when the poller added the RideSystems format used by UVA's public live map (`8638718`, plus a later fix for how report times are read). Three new suites cover later features: the GTFS import (`b45a4f0`), live mode (`8638718`) and the simulation clock (`d024a9d`).

### Tests by suite

| File | Tests | Covers |
|---|---|---|
| `tests/transloc_poller.test.ts` | 29 | TransLoc OpenAPI 1.2 and RideSystems parsing (lat/long, route IDs, timestamps and report age, mph → m/s, off-route and malformed rows, format detection), 5 s polling, stop, HTTP / JSON / network errors with cache fallback, timeouts, staleness, exponential backoff and cap, rate limiting, no overlapping requests, env configuration |
| `tests/eta_engine.test.ts` | 21 | GPS → route projection, Charlottesville service clock (EST/EDT), driver breaks at Barracks Road and Runk (active, overdue, ordinary dwell, moving bus, expected length), break compensation, delay badges, fallback, TransLoc telemetry ingestion, fleet-aware break timing, held-out accuracy |
| `tests/stop_view.test.tsx` | 18 | Countdown format, sorted cards, Driver Break Active / Delayed +6m / On time / Boarding badges, per-second countdown at the simulation clock rate, real-time updates, fallback label, model breakdown toggle, waiting state, data source label, stop list selection, click a stop → details |
| `tests/eta.test.ts` | 17 | MVP: route data, simulation, features, backprop gradient check, model behaviour |
| `tests/detection-reports.test.ts` | 9 | MVP: extended-stop detection, rider reports |
| `tests/gtfs.test.ts` | 10 | Post-Alpha: GTFS CSV parsing, route and stop extraction, service windows and status |
| `tests/live_mode.test.ts` | 5 | Post-Alpha: real Gold Line buses drive the map and ETAs; fallback to the simulation |
| `tests/sim_clock.test.ts` | 4 | Post-Alpha: the simulation starts at the current Charlottesville date and time |

## Coverage

`npm run coverage` (Vitest + v8) measures the three modules delivered under Issues #1–#3:

| File | Statements | Branches | Functions | Lines |
|---|---|---|---|---|
| `src/services/translocPoller.ts` | 94.3% | 82.2% | 96.4% | 100% |
| `src/ai/etaEngine.ts` | 99.1% | 88.0% | 100% | 100% |
| `src/components/StopDetailsView.tsx` | 93.2% | 86.6% | 84.6% | 97.8% |
| **Alpha total** | **95.8%** | **85.2%** | **94.0%** | **99.6%** |

Measured across all of `src/`, line coverage is 67.1%. The gap is prototype code that has no automated tests: the Leaflet map, dashboard panels, analytics charts, the browser simulation controller and the API route handlers.

## Model accuracy

All accuracy figures are on **synthetic** trips from the TrueTransit simulator, not real UVA shuttle data. They show how the model does on the simulated dynamics only.

Held-out test split (60 runs, 108,000 predictions; `npm run train` → `src/data/evaluation.json`):

| Model | MAE (min) |
|---|---|
| Speed–distance baseline | 7.05 |
| Historical average + expected breaks (schedule-like) | 3.07 |
| Neural net, no context | 2.74 |
| **ETA engine (neural net + context, shown in app)** | **2.56** |

These are from the retrain on the official GTFS route geometry (`b45a4f0`). At the end of the Alpha, on the earlier OpenStreetMap geometry, the engine scored 2.48.

Other measurements of the same model (`npm run evaluate` → `src/data/demo-scenarios.json`):
- Fresh synthetic runs with an unseen seed: 2.32
- Demo scenarios:
  - Default (Tue 8:05 AM, clear): 1.60
  - Traffic congestion: 1.69
  - Rain: 2.02
  - JPJ event: 1.65
  - Extended stop (7 min hold): 1.53
  - Congestion + rain + hold: 2.51

**The 2.0 min target is not met overall.** Changes made during Issue #2:
1. The network predicts a correction to the schedule-aware time.
2. Break timing accounts for the other buses.
3. A labelling bug was fixed: samples where the bus was already boarding had been labelled with its next lap.
4. The network was enlarged and trained on more runs.

Together these cut test MAE from 2.69 to 2.48 (on the Alpha's OpenStreetMap geometry). Most of the remaining error comes from trips longer than 20 minutes that pass both break points (MAE 3.4 min). When no quarter-hour departure fits, the simulated break length is random, and GPS can't predict it. Closing the gap would mean tuning the model to the simulator's internals, which would not carry over to real buses. The right next step is retraining on real UTS GPS and arrival history.

## AI vs. refined tests

All 87 tests written since the MVP prototype (the 68 Alpha-issue tests and 19 post-Alpha tests) were generated by an AI coding agent (Claude Code). The team has not hand-refined any yet, so the ratio is currently **87 AI : 0 refined** and the planned 3 : 1 target can't be reported. To measure it, team members review and edit tests, and each edited test is counted as refined. Good candidates are the accuracy bound in `eta_engine.test.ts`, the badge thresholds, and the countdown-rate tests in `stop_view.test.tsx`.

## Known limitations

- **Live vehicle data comes from an unofficial feed.** Real Gold Line positions come from the RideSystems feed behind UVA's public live map (verified on 2026-11-05 with two buses in service). The feed is undocumented, so it may change without notice. Its `TimeStamp` field was once seen 7 hours off, so report times are taken from each vehicle's report age instead. Without `TRANSLOC_VEHICLES_URL` set, or outside Gold Line service hours, the app shows labelled simulated shuttles.
- **The model has not been retrained on real data.** Live buses are predicted by the engine trained on simulated trips.
- **Break points are team field observation**, not a published UTS schedule. They cover the Gold Line's Emmet St routing only; the variant that turns toward Shannon Library from McCormick Rd is out of scope for this MVP.
- **Accuracy is synthetic** (see above).

## Reproduce

```bash
npm install
npm test                    # 113 tests
npm run coverage            # Alpha module coverage → coverage/
npm run evaluate:heldout    # engine MAE on fresh simulated runs
npm run train               # retrain (~3 min) → src/data/evaluation.json
npm run evaluate            # demo-scenario scores → src/data/demo-scenarios.json
```
