const MAX_BACKOFF_MS = 60 * 60_000;
/** Ticks come about one interval apart; one a little early still counts. */
const EARLY_TICK = 0.9;
/** Reasons a retry cannot fix, so signals are ignored until the reader refreshes by hand. */
const FINAL_ERRORS: ReadonlySet<string> = new Set(["not_connected", "forbidden"]);

/**
 * What a host keeps for one live source it re-reads when the server signals. The server ticks at
 * the declared interval; the host decides which ticks to act on. Ignoring a tick is not polling:
 * nothing here schedules a read. After errors, ticks are skipped so the source is read at most
 * every `interval * 2 ** failures`, which never exceeds the larger of the declared interval and
 * an hour, and never drops below the declared interval.
 */
export function createPageSourceFeed(now: () => number = Date.now) {
  let failures = 0;
  let stopped = false;
  let reading = false;
  let lastAt = 0;
  return {
    /** A read has begun. One the page asked for clears a stop; a tick's does not. */
    begin(askedByPage: boolean) {
      if (askedByPage) stopped = false;
      reading = true;
      lastAt = now();
    },
    end(error?: string) {
      reading = false;
      if (error === undefined) {
        failures = 0;
        stopped = false;
      } else {
        failures += 1;
        stopped = FINAL_ERRORS.has(error);
      }
    },
    /** Whether a tick that arrives now should be read: visible, not read lately, not stopped. */
    acts(everySeconds: number, hidden: boolean) {
      if (hidden || stopped || reading) return false;
      const every = everySeconds * 1000;
      const gap = Math.min(every * 2 ** failures, Math.max(every, MAX_BACKOFF_MS));
      return now() - lastAt >= gap * EARLY_TICK;
    },
  };
}
