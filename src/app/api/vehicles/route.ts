import { connection } from "next/server";
import { getVehiclePoller } from "@/server/vehicle-poller";

/**
 * Gold Line vehicle telemetry, from UVA's public live-map feed by default (or the feed
 * in TRANSLOC_VEHICLES_URL). One poller per server process, shared with the history
 * collector; its rate limit means at most one upstream request per 5 s no matter how many
 * clients poll this route. With TRANSLOC_VEHICLES_URL=off it returns { configured: false }
 * and the app reports the live feed as turned off.
 */
export async function GET() {
  await connection(); // env may be set after build; always run at request time
  const poller = getVehiclePoller();
  if (!poller) return Response.json({ configured: false });
  const snapshot = await poller.pollOnce();
  return Response.json({ configured: true, ...snapshot });
}
