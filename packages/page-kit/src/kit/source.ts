import { pageLiveRefreshSeconds } from "@rakazo/contracts";
import { useEffect, useSyncExternalStore } from "react";
import { hostMessage } from "./host-messages.js";

const FETCH_MESSAGE = "rakazo-page:source-fetch";
const ANSWER_MESSAGE = "rakazo-page:source";
/** A host that never answers leaves the source with its last value and a failed refresh. */
const ANSWER_TIMEOUT_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60_000;
/** Reasons a retry cannot fix, so automatic refresh stops until the reader refreshes by hand. */
const FINAL_ERRORS: ReadonlySet<string> = new Set(["not_connected", "forbidden"]);
const KNOWN_ERRORS: ReadonlySet<string> = new Set([
  ...FINAL_ERRORS,
  "too_large",
  "rate_limited",
  "failed",
]);

type SourceRecord = {
  value: unknown;
  asOf?: string;
  /** True once a live value has arrived; the value stays on screen while later refreshes fail. */
  fresh: boolean;
  updating: boolean;
  error?: string;
  status: "snapshot" | "loading" | "live" | "error";
  refresh: () => void;
};
type SourceState = Omit<SourceRecord, "refresh">;

type Entry = {
  id: string;
  live: boolean;
  declaredSeconds?: number;
  optionSeconds?: number;
  state: SourceState;
  record: SourceRecord;
  listeners: Set<() => void>;
  inFlight: boolean;
  failures: number;
  /** Set when the last failure cannot fix itself. */
  stopped: boolean;
  lastAt: number;
  timer?: ReturnType<typeof setTimeout>;
  answerTimer?: ReturnType<typeof setTimeout>;
  subscribe: (listener: () => void) => () => void;
  refresh: () => void;
};

const entries = new Map<string, Entry>();
const waiting = new Set<Entry>();

/** Only hosts that fetch live values for the page mark the document. */
function liveAvailable(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute("data-live");
}

function commit(entry: Entry, patch: Partial<SourceState>) {
  entry.state = { ...entry.state, ...patch };
  if (!entry.state.error) delete entry.state.error;
  entry.record = { ...entry.state, refresh: entry.refresh };
  for (const listener of entry.listeners) listener();
}

function onAnswer(event: MessageEvent) {
  const data = hostMessage(event);
  if (data?.type !== ANSWER_MESSAGE || typeof data.id !== "string") return;
  const entry = entries.get(data.id);
  if (entry?.inFlight) settle(entry, data);
}

function track(entry: Entry, on: boolean) {
  const before = waiting.size;
  if (on) waiting.add(entry);
  else waiting.delete(entry);
  if (before === 0 && waiting.size > 0) window.addEventListener("message", onAnswer);
  if (before > 0 && waiting.size === 0) window.removeEventListener("message", onAnswer);
}

function intervalMs(entry: Entry): number | undefined {
  const seconds = pageLiveRefreshSeconds(entry.optionSeconds ?? entry.declaredSeconds);
  return seconds === undefined ? undefined : seconds * 1000;
}

function hidden() {
  return typeof document !== "undefined" && document.hidden;
}

/** Plans the next automatic fetch: one interval after the last, doubling after each failure. */
function schedule(entry: Entry) {
  clearTimeout(entry.timer);
  entry.timer = undefined;
  const every = intervalMs(entry);
  if (!entry.live || every === undefined || entry.stopped || entry.inFlight) return;
  if (entry.listeners.size === 0 || hidden()) return;
  const wait = Math.min(every * 2 ** entry.failures, MAX_BACKOFF_MS);
  entry.timer = setTimeout(() => fetchNow(entry), Math.max(0, entry.lastAt + wait - Date.now()));
}

function settle(entry: Entry, data: Record<string, unknown> | null) {
  clearTimeout(entry.answerTimer);
  entry.inFlight = false;
  track(entry, false);
  if (data?.ok === true && "value" in data) {
    entry.failures = 0;
    entry.stopped = false;
    commit(entry, {
      value: data.value,
      asOf: typeof data.asOf === "string" ? data.asOf : new Date().toISOString(),
      fresh: true,
      updating: false,
      status: "live",
      error: undefined,
    });
  } else {
    const error =
      typeof data?.error === "string" && KNOWN_ERRORS.has(data.error) ? data.error : "failed";
    entry.failures += 1;
    entry.stopped = FINAL_ERRORS.has(error);
    commit(entry, { updating: false, status: "error", error });
  }
  schedule(entry);
}

/** Asks the host for a fresh value. The message names only the source; the host knows the rest. */
function fetchNow(entry: Entry) {
  if (!entry.live || entry.inFlight || !liveAvailable()) return;
  clearTimeout(entry.timer);
  entry.timer = undefined;
  entry.inFlight = true;
  entry.lastAt = Date.now();
  track(entry, true);
  entry.answerTimer = setTimeout(() => settle(entry, null), ANSWER_TIMEOUT_MS);
  commit(entry, {
    updating: true,
    status: entry.state.status === "snapshot" ? "loading" : entry.state.status,
  });
  window.parent?.postMessage({ type: FETCH_MESSAGE, id: entry.id }, "*");
}

function entryFor(id: string): Entry {
  const known = entries.get(id);
  if (known) return known;
  const declared = (globalThis as { __rakazoPageSources?: Record<string, unknown> })
    .__rakazoPageSources;
  if (!declared || !Object.hasOwn(declared, id)) {
    throw new Error(`useSource("${id}"): this page declares no source with that id.`);
  }
  const record = declared[id] as {
    value?: unknown;
    snapshot?: unknown;
    asOf?: string;
    live?: { refreshSeconds?: unknown };
  } | null;
  const object = record && typeof record === "object" ? record : null;
  const seconds = object?.live?.refreshSeconds;
  const state: SourceState = {
    value: object ? (object.value ?? object.snapshot) : record,
    asOf: object?.asOf,
    fresh: false,
    updating: false,
    status: "snapshot",
  };
  const entry: Entry = {
    id,
    live: Boolean(object?.live) && liveAvailable(),
    declaredSeconds: typeof seconds === "number" ? seconds : undefined,
    state,
    record: { ...state, refresh: () => {} },
    listeners: new Set(),
    inFlight: false,
    failures: 0,
    stopped: false,
    lastAt: 0,
    subscribe(listener) {
      entry.listeners.add(listener);
      if (entry.listeners.size === 1) {
        document.addEventListener("visibilitychange", onVisibility);
        if (!hidden() && entry.lastAt === 0) fetchNow(entry);
        else schedule(entry);
      }
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size > 0) return;
        document.removeEventListener("visibilitychange", onVisibility);
        clearTimeout(entry.timer);
        entry.timer = undefined;
      };
    },
    refresh() {
      entry.stopped = false;
      fetchNow(entry);
    },
  };
  function onVisibility() {
    if (hidden()) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    } else if (entry.lastAt === 0) fetchNow(entry);
    else schedule(entry);
  }
  entry.record = { ...state, refresh: entry.refresh };
  entries.set(id, entry);
  return entry;
}

/**
 * A data source the page declares, as {value, asOf, fresh, updating, error?, status, refresh}.
 * It starts as the declared snapshot. Where the host can fetch it live, the host reads it for the
 * person viewing the page and the value is replaced, refreshed at the declared `refreshSeconds`
 * (or the option's) while the page is visible. A failed refresh keeps the last good value.
 */
export function useSource(id: string, options?: { refreshSeconds?: number }): SourceRecord {
  const entry = entryFor(id);
  const seconds = options?.refreshSeconds;
  useEffect(() => {
    entry.optionSeconds = typeof seconds === "number" ? seconds : undefined;
    schedule(entry);
  }, [entry, seconds]);
  return useSyncExternalStore(
    entry.subscribe,
    () => entry.record,
    () => entry.record,
  );
}
