"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { GOLD_LINE_ID, type LineCatalog, type TransitLine } from "./lines";
import { buildNetwork, distanceM, type Network, type Run } from "./network";
import { route as goldRoute } from "./route";
import type { Snapshot } from "./live/controller";
import type { NetworkStatus } from "@/services/lineFeeds";

/**
 * Browser data for the "All lines" view and the trip planner: every line's geometry
 * (/api/lines?all=1, loaded once) and the live network state (/api/network/status, polled).
 */

let network: { catalog: LineCatalog; net: Network } | null = null;
let networkError: string | null = null;
let networkRequest: Promise<void> | null = null;
const networkListeners = new Set<() => void>();

function loadNetwork() {
  networkRequest ??= fetch("/api/lines?all=1")
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((catalog: LineCatalog) => {
      network = { catalog, net: buildNetwork(catalog.lines) };
      networkError = null;
    })
    .catch((e: unknown) => {
      networkError = e instanceof Error ? e.message : String(e);
      networkRequest = null;
      // Try again shortly; the "All lines" view shows the error meanwhile.
      setTimeout(() => networkListeners.size && loadNetwork(), 5000);
    })
    .finally(() => networkListeners.forEach((l) => l()));
}

const subscribeNetwork = (cb: () => void) => {
  networkListeners.add(cb);
  loadNetwork();
  return () => networkListeners.delete(cb);
};

let networkSnapshot: { net: Network | null; catalog: LineCatalog | null; error: string | null } = { net: null, catalog: null, error: null };
function getNetworkSnapshot() {
  if (networkSnapshot.net !== (network?.net ?? null) || networkSnapshot.error !== networkError) {
    networkSnapshot = { net: network?.net ?? null, catalog: network?.catalog ?? null, error: networkError };
  }
  return networkSnapshot;
}
const SERVER_NETWORK = { net: null, catalog: null, error: null };

export function useNetwork() {
  return useSyncExternalStore(subscribeNetwork, getNetworkSnapshot, () => SERVER_NETWORK);
}

const STATUS_POLL_MS = 10_000;
const STATUS_RETRY_MS = 4000;

export interface NetworkStatusState {
  status: NetworkStatus | null;
  /** Consecutive failed polls (0 when the last one worked). */
  failures: number;
  error: string | null;
}

/** Polls /api/network/status every 10 s; after a failure it retries every 4 s until it works. */
export function useNetworkStatus(enabled = true): NetworkStatusState {
  const [state, setState] = useState<NetworkStatusState>({ status: null, failures: 0, error: null });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let ok = false;
      try {
        const r = await fetch("/api/network/status", { cache: "no-store" });
        if (!r.ok) throw new Error(`Server answered HTTP ${r.status}`);
        const status = (await r.json()) as NetworkStatus;
        ok = true;
        if (alive) setState({ status, failures: 0, error: null });
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        if (alive) setState((s) => ({ ...s, failures: s.failures + 1, error }));
      }
      if (alive) timer = setTimeout(tick, ok ? STATUS_POLL_MS : STATUS_RETRY_MS);
    };
    void tick();
    const wake = () => document.visibilityState !== "hidden" && (clearTimeout(timer), void tick());
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      alive = false;
      clearTimeout(timer);
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [enabled]);
  return state;
}

/**
 * Gold Line runs from the browser's full Gold Line model (one per bus), keyed like the
 * server's runs so they replace the server's all-lines ETAs for the same bus. Gold stops are matched to TransLoc's
 * route-67 stops by position (names drift: TransLoc renames and renumbers stops).
 */
export function goldRuns(snapshot: Snapshot | null, goldLine: TransitLine | undefined): Run[] {
  if (!snapshot || !goldLine || !snapshot.vehicles.length) return [];
  const now = snapshot.at;
  const stopIdAt = goldRoute.stops.map((g) => {
    let best: { id: string; d: number } | null = null;
    for (const s of goldLine.stops) {
      const d = distanceM([g.lat, g.lon], [s.lat, s.lon]);
      if (d <= 30 && (!best || d < best.d)) best = { id: s.id, d };
    }
    return best?.id;
  });
  const byVehicle = new Map<string, Run>();
  const labels = new Map(snapshot.vehicles.map((v) => [v.id, v.label]));
  snapshot.predictionsByStop.forEach((etas, stopIndex) => {
    const stopId = stopIdAt[stopIndex];
    if (!stopId) return;
    for (const e of etas) {
      const key = `${GOLD_LINE_ID}:${e.vehicleId}`;
      let run = byVehicle.get(key);
      if (!run) byVehicle.set(key, (run = { lineId: GOLD_LINE_ID, key, label: labels.get(e.vehicleId), source: "truetransit", calls: [], loop: true }));
      run.calls.push({ stopId, at: now + Math.max(0, e.boarding ? 0 : e.etaSec) * 1000 });
    }
  });
  for (const run of byVehicle.values()) run.calls.sort((a, b) => a.at - b.at);
  return [...byVehicle.values()];
}

/** All runs: TrueTransit UTS ETAs + CAT from the server, with the browser's Gold Line runs taking precedence. */
export function useRuns(status: NetworkStatus | null, gold: Snapshot | null, net: Network | null): Run[] {
  // The Gold snapshot republishes every second; rebuild runs at most every 5 s or when the
  // server status changes, so the planner doesn't churn.
  const goldTick = gold ? Math.floor(gold.version / 5) : 0;
  return useMemo(() => {
    const goldLine = net?.lineById.get(GOLD_LINE_ID);
    const ours = goldRuns(gold, goldLine);
    const replaced = new Set(ours.map((r) => r.key));
    return [...(status?.runs ?? []).filter((r) => !replaced.has(r.key)), ...ours];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, goldTick, net]);
}
