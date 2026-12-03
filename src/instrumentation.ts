/**
 * Runs once when the Next.js server starts: begin recording real arrivals and keep
 * retraining the ETA models from them for as long as the server runs: the Gold Line's
 * (src/server/history/service.ts) and the all-lines network (src/server/network/service.ts).
 * Not awaited, so the server is ready immediately.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getHistoryService } = await import("./server/history/service");
  void getHistoryService()
    .start()
    .catch((e) => console.error(`[history] failed to start: ${(e as Error).message}`));
  const { getNetworkEtaService } = await import("./server/network/service");
  void getNetworkEtaService()
    .start()
    .catch((e) => console.error(`[network] failed to start: ${(e as Error).message}`));
}
