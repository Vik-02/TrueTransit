"use client";

import { useSyncExternalStore } from "react";
import { SimController, type Snapshot } from "./controller";

let controller: SimController | null = null;

/** Browser-only singleton. Never call during server rendering. */
export function getController(): SimController {
  if (typeof window === "undefined") throw new Error("SimController is browser-only");
  if (!controller) controller = new SimController();
  return controller;
}

const subscribe = (cb: () => void) => getController().subscribe(cb);
const getSnapshot = () => getController().getSnapshot();
const getServerSnapshot = () => null;

/** Current simulation snapshot, or null during server render / hydration. */
export function useSim(): Snapshot | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
