/**
 * Runs once when the Next.js server starts: begin recording real Gold Line arrivals and
 * keep retraining the ETA model from them for as long as the server runs
 * (src/server/history/service.ts). Not awaited, so the server is ready immediately.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getHistoryService } = await import("./server/history/service");
  void getHistoryService()
    .start()
    .catch((e) => console.error(`[history] failed to start: ${(e as Error).message}`));
}
