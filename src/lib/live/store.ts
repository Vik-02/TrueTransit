"use client";

import { useSyncExternalStore } from "react";
import { LiveController, type Snapshot } from "./controller";

let controller: LiveController | null = null;

/** Browser-only singleton. Never call during server rendering. */
export function getController(): LiveController {
  if (typeof window === "undefined") throw new Error("LiveController is browser-only");
  if (!controller) controller = new LiveController();
  return controller;
}

const subscribe = (cb: () => void) => getController().subscribe(cb);
const getSnapshot = () => getController().getSnapshot();
const getServerSnapshot = () => null;

/** Current Gold Line snapshot, or null during server render / hydration. */
export function useLive(): Snapshot | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
