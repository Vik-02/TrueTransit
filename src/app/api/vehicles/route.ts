import { connection } from "next/server";
import { createTranslocPollerFromEnv, type TranslocPoller } from "@/services/translocPoller";

/**
 * Gold Line vehicle telemetry from the TransLoc feed, when one is configured.
 * One poller per server instance; its rate limit means at most one upstream request
 * per 5 s no matter how many clients poll this route. Without TRANSLOC_VEHICLES_URL
 * it returns { configured: false } and the app keeps its simulated shuttles.
 */

let poller: TranslocPoller | null | undefined;

export async function GET() {
  await connection(); // env may be set after build; always run at request time
  if (poller === undefined) poller = createTranslocPollerFromEnv(process.env);
  if (!poller) return Response.json({ configured: false });
  const snapshot = await poller.pollOnce();
  return Response.json({ configured: true, ...snapshot });
}
