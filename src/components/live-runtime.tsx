"use client";

import { useEffect } from "react";
import { getController } from "@/lib/live/store";

/** Starts the Gold Line live feed once; it keeps running across page navigation. */
export function LiveRuntime() {
  useEffect(() => {
    getController().start();
  }, []);
  return null;
}
