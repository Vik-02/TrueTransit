"use client";

import { useEffect } from "react";
import { getController } from "@/lib/sim/store";

/** Starts the browser-side simulation once; it keeps running across page navigation. */
export function SimRuntime() {
  useEffect(() => {
    getController().start();
  }, []);
  return null;
}
