/**
 * Connection state for the Gold Line vehicle feed (/api/vehicles), and how soon to poll
 * again. Pure so the reconnect policy is easy to test:
 *
 *   connecting    first request not answered yet
 *   live          the latest poll returned fresh feed data
 *   reconnecting  recent polls failed; retrying every few seconds
 *   error         failures kept going (about 30 s) or the server says the feed is off;
 *                 still retrying in the background, just less often
 *
 * There is no simulated fallback: while the feed is down the app shows the last known
 * buses until their reports are 3 minutes old, then none.
 */

export type FeedConnection = "connecting" | "live" | "reconnecting" | "error";

export interface FeedState {
  connection: FeedConnection;
  consecutiveFailures: number;
  /** Epoch ms of the last successful poll, null if never. */
  lastSuccessAt: number | null;
  /** Why the latest poll failed (null after a success). */
  lastError: string | null;
  /** The server has the feed turned off (TRANSLOC_VEHICLES_URL=off). */
  disabled: boolean;
  /** When the next poll is due (epoch ms). */
  nextPollAt: number | null;
  /** Gold Line buses in the latest successful response. */
  vehicleCount: number;
}

export const POLL_MS = 5000;
/** Quick retries while reconnecting. */
export const RETRY_MS = 3000;
/** Failures in a row (~30 s of retries) before the problem is reported as a real error. */
export const FAILURES_BEFORE_ERROR = 10;
/** Background retry interval once in the error state. */
export const ERROR_RETRY_MS = 30_000;

export const INITIAL_FEED_STATE: FeedState = {
  connection: "connecting",
  consecutiveFailures: 0,
  lastSuccessAt: null,
  lastError: null,
  disabled: false,
  nextPollAt: null,
  vehicleCount: 0,
};

export type PollOutcome =
  | { ok: true; vehicleCount: number }
  /** `fatal`: retrying quickly won't help (e.g. the feed is switched off on the server). */
  | { ok: false; error: string; fatal?: boolean; disabled?: boolean };

export function nextFeedState(prev: FeedState, outcome: PollOutcome, now: number): FeedState {
  if (outcome.ok) {
    return {
      connection: "live",
      consecutiveFailures: 0,
      lastSuccessAt: now,
      lastError: null,
      disabled: false,
      nextPollAt: now + POLL_MS,
      vehicleCount: outcome.vehicleCount,
    };
  }
  const failures = prev.consecutiveFailures + 1;
  const isError = outcome.fatal || failures >= FAILURES_BEFORE_ERROR;
  return {
    ...prev,
    connection: isError ? "error" : "reconnecting",
    consecutiveFailures: failures,
    lastError: outcome.error,
    disabled: !!outcome.disabled,
    nextPollAt: now + (isError ? ERROR_RETRY_MS : RETRY_MS),
  };
}

/** /api/vehicles response. */
export interface VehicleFeedBody {
  configured: boolean;
  status?: "live" | "cached" | "unavailable";
  stale?: boolean;
  error?: string | null;
  vehicles?: unknown[];
}

/**
 * Classify one /api/vehicles answer. Only fresh upstream data counts as success; a cached
 * answer means the server's own upstream request just failed.
 */
export function classifyFeedBody(body: VehicleFeedBody, vehicleCount: number): PollOutcome {
  if (!body.configured) return { ok: false, error: "The live vehicle feed is turned off on this server.", fatal: true, disabled: true };
  if (body.status === "live" && !body.stale) return { ok: true, vehicleCount };
  const why = body.error ? ` (${body.error})` : "";
  return { ok: false, error: `TransLoc is not responding${why}.` };
}
