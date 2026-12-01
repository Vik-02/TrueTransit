import { createTranslocPollerFromEnv, type TranslocPoller } from "@/services/translocPoller";

/**
 * One Gold Line vehicle poller per server process, shared by /api/vehicles and the
 * history collector, so the unofficial feed still sees at most one request per 5 s.
 * Kept on globalThis because instrumentation and route handlers are bundled separately.
 */
const KEY = Symbol.for("truetransit.vehiclePoller");
type Holder = { [KEY]?: TranslocPoller | null };

export function getVehiclePoller(): TranslocPoller | null {
  const g = globalThis as Holder;
  if (g[KEY] === undefined) g[KEY] = createTranslocPollerFromEnv(process.env);
  return g[KEY] ?? null;
}
