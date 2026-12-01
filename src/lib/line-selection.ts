"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { LineSummary, TransitLine } from "./lines";
import type { LineStatus } from "@/services/lineFeeds";

/**
 * Which line the rider is looking at, shared by the header picker and the dashboard.
 * Remembered per browser (localStorage); defaults to every line at once.
 */

/** The "All lines" view (every line on one map, stop arrivals and trip planning). */
export const ALL_LINES_ID = "all";

const STORAGE_KEY = "tt-line-v2";
let selected: string | null = null;
const listeners = new Set<() => void>();

function readStored(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) || ALL_LINES_ID;
  } catch {
    return ALL_LINES_ID;
  }
}

export function setSelectedLine(id: string) {
  selected = id;
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // storage unavailable: selection lasts for this page only
  }
  listeners.forEach((l) => l());
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export function useSelectedLine(): string {
  return useSyncExternalStore(
    subscribe,
    () => (selected ??= readStored()),
    () => ALL_LINES_ID,
  );
}

// ---------------------------------------------------------------------------------------
// Catalog (/api/lines)

export interface CatalogIndex {
  lines: LineSummary[];
  utsSource: "transloc-live" | "snapshot";
  utsRetrievedAt: string | null;
  catRetrievedAt: string | null;
}

let catalog: CatalogIndex | null = null;
let catalogRequest: Promise<void> | null = null;
const catalogListeners = new Set<() => void>();

function loadCatalog() {
  catalogRequest ??= fetch("/api/lines")
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((body: CatalogIndex) => {
      catalog = body;
      catalogListeners.forEach((l) => l());
    })
    .catch(() => {
      catalogRequest = null; // retry on next subscribe
    });
}

const subscribeCatalog = (cb: () => void) => {
  catalogListeners.add(cb);
  loadCatalog();
  return () => catalogListeners.delete(cb);
};

/** Every selectable line, or null while loading. */
export function useLineCatalog(): CatalogIndex | null {
  return useSyncExternalStore(subscribeCatalog, () => catalog, () => null);
}

// ---------------------------------------------------------------------------------------
// One line's geometry and live status

const lineCache = new Map<string, Promise<TransitLine>>();
function fetchLine(id: string): Promise<TransitLine> {
  let p = lineCache.get(id);
  if (!p) {
    p = fetch(`/api/lines?id=${encodeURIComponent(id)}`).then((r) =>
      r.ok ? r.json() : Promise.reject(new Error(r.status === 404 ? "This line is not in the current TransLoc list." : `HTTP ${r.status}`)),
    );
    lineCache.set(id, p);
    p.catch(() => lineCache.delete(id));
  }
  return p;
}

export function useLine(id: string): { line: TransitLine | null; error: string | null } {
  const [state, setState] = useState<{ id: string; line: TransitLine | null; error: string | null }>({ id, line: null, error: null });
  useEffect(() => {
    let alive = true;
    fetchLine(id).then(
      (line) => alive && setState({ id, line, error: null }),
      (e: unknown) => alive && setState({ id, line: null, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      alive = false;
    };
  }, [id]);
  return state.id === id ? { line: state.line, error: state.error } : { line: null, error: null };
}

/** Polls /api/lines/status: every 10 s for live UTS lines, every minute for CAT timetables. */
export function useLineStatus(id: string, agency: "uts" | "cat" | undefined): LineStatus | null {
  const [state, setState] = useState<{ id: string; status: LineStatus | null }>({ id, status: null });
  useEffect(() => {
    if (!agency) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const r = await fetch(`/api/lines/status?id=${encodeURIComponent(id)}`);
        if (r.ok) {
          const status = (await r.json()) as LineStatus;
          if (alive) setState({ id, status });
        }
      } catch {
        // keep the last status; the UI shows its age
      }
      if (alive) timer = setTimeout(tick, agency === "uts" ? 10_000 : 60_000);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [id, agency]);
  return state.id === id ? state.status : null;
}
