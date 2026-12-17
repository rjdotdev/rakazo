import { pageLiveRefreshSeconds } from "@rakazo/contracts";
import { useEffect, useSyncExternalStore } from "react";
import { applyDataUpdate } from "./data-update.js";
import { hostMessage } from "./host-messages.js";

const FETCH_MESSAGE = "rakazo-page:source-fetch";
const ANSWER_MESSAGE = "rakazo-page:source";
const KNOWN_ERRORS: ReadonlySet<string> = new Set([
  "not_connected",
  "forbidden",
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
  /** When a reading last arrived, or 0 before the first request. */
  lastAt: number;
  subscribe: (listener: () => void) => () => void;
  refresh: () => void;
};

const entries = new Map<string, Entry>();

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

function hidden() {
  return typeof document !== "undefined" && document.hidden;
}

/**
 * The host answers the page's requests and also pushes a reading when the server signals that the
 * source is due. Nothing here times a refresh: automatic refresh belongs to the server's signal.
 */
function settle(entry: Entry, data: Record<string, unknown>) {
  entry.inFlight = false;
  entry.lastAt = Date.now();
  if (data.ok === true && "value" in data) {
    // The first reading replaces the snapshot the page opened with; only a later one is news.
    const news = entry.state.fresh && !sameValue(entry.state.value, data.value);
    const update = () =>
      commit(entry, {
        value: data.value,
        asOf: typeof data.asOf === "string" ? data.asOf : new Date().toISOString(),
        fresh: true,
        updating: false,
        status: "live",
        error: undefined,
      });
    if (news)
      applyDataUpdate(() => {
        update();
        return true;
      });
    else update();
  } else {
    const error =
      typeof data.error === "string" && KNOWN_ERRORS.has(data.error) ? data.error : "failed";
    commit(entry, { updating: false, status: "error", error });
  }
}

/** Asks the host for a fresh value. The message names only the source; the host knows the rest. */
function fetchNow(entry: Entry) {
  if (!entry.live || entry.inFlight || !liveAvailable()) return;
  entry.inFlight = true;
  entry.lastAt = Date.now();
  commit(entry, {
    updating: true,
    status: entry.state.status === "snapshot" ? "loading" : entry.state.status,
  });
  window.parent?.postMessage({ type: FETCH_MESSAGE, id: entry.id }, "*");
}

/** Coming back to a page that missed signals while hidden: read again if a reading is due. */
function catchUp(entry: Entry) {
  if (entry.inFlight || hidden()) return;
  const seconds = pageLiveRefreshSeconds(entry.optionSeconds ?? entry.declaredSeconds);
  if (entry.lastAt === 0 || (seconds !== undefined && Date.now() - entry.lastAt >= seconds * 1000))
    fetchNow(entry);
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function declaredSources(): Record<string, unknown> | undefined {
  return (globalThis as { __rakazoPageSources?: Record<string, unknown> }).__rakazoPageSources;
}

/** The sources the page just loaded declares, for a redrawn page to refresh what it already read. */
export const declaredNow = () => declaredSources() ?? {};

/** What a declared source holds: its snapshot and reading time, and how often it is live. */
function declaredSnapshot(declared: unknown) {
  const record = declared as {
    value?: unknown;
    snapshot?: unknown;
    asOf?: string;
    live?: { refreshSeconds?: unknown };
  } | null;
  const object = record && typeof record === "object" ? record : null;
  const seconds = object?.live?.refreshSeconds;
  return {
    value: object ? (object.value ?? object.snapshot) : record,
    asOf: object?.asOf,
    live: Boolean(object?.live),
    seconds: typeof seconds === "number" ? seconds : undefined,
  };
}

/**
 * Draws a newer saved version's data into the running page: the sources it declares now, without
 * redrawing the page. A source already read live keeps that reading, which is newer than any
 * snapshot. Returns whether the data changed.
 */
export function updateDeclaredSources(next: Record<string, unknown>): boolean {
  (globalThis as { __rakazoPageSources?: unknown }).__rakazoPageSources = next;
  let changed = false;
  for (const entry of entries.values()) {
    // A new version has its own host follower. Even a fresh reading needs a new subscription.
    entry.inFlight = false;
    entry.lastAt = 0;
    if (!Object.hasOwn(next, entry.id)) {
      // No longer declared: nothing may read it live or keep showing what it read.
      entry.live = false;
      entries.delete(entry.id);
      commit(entry, {
        value: undefined,
        asOf: undefined,
        fresh: false,
        updating: false,
        status: "snapshot",
        error: undefined,
      });
      continue;
    }
    const { value, asOf, live, seconds } = declaredSnapshot(next[entry.id]);
    entry.declaredSeconds = seconds;
    const liveNow = live && liveAvailable();
    // Live became static or the other way round: the old reading is not this source's any more.
    const rebound = entry.live !== liveNow;
    entry.live = liveNow;
    if (rebound)
      commit(entry, { fresh: false, updating: false, status: "snapshot", error: undefined });
    if (liveNow && entry.listeners.size > 0) fetchNow(entry);
    if (entry.state.fresh) continue;
    const same = sameValue(entry.state.value, value);
    if (same && entry.state.asOf === asOf) continue;
    if (!same) changed = true;
    commit(entry, { value, asOf });
  }
  return changed;
}

function entryFor(id: string): Entry {
  const known = entries.get(id);
  if (known) return known;
  const declared = declaredSources();
  if (!declared || !Object.hasOwn(declared, id)) {
    throw new Error(`useSource("${id}"): this page declares no source with that id.`);
  }
  const { value, asOf, live, seconds } = declaredSnapshot(declared[id]);
  const state: SourceState = {
    value,
    asOf,
    fresh: false,
    updating: false,
    status: "snapshot",
  };
  const entry: Entry = {
    id,
    live: live && liveAvailable(),
    declaredSeconds: seconds,
    state,
    record: { ...state, refresh: () => {} },
    listeners: new Set(),
    inFlight: false,
    lastAt: 0,
    subscribe(listener) {
      entry.listeners.add(listener);
      if (entry.listeners.size === 1) {
        window.addEventListener("message", onAnswer);
        document.addEventListener("visibilitychange", onVisibility);
        catchUp(entry);
      }
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size > 0) return;
        document.removeEventListener("visibilitychange", onVisibility);
        // Keep listening until an in-flight read settles so its reply updates the entry and clears inFlight.
        if (!entry.inFlight) window.removeEventListener("message", onAnswer);
      };
    },
    refresh() {
      fetchNow(entry);
    },
  };
  function onAnswer(event: MessageEvent) {
    const data = hostMessage(event);
    if (!entry.live || data?.type !== ANSWER_MESSAGE || data.id !== entry.id) return;
    settle(entry, data);
    if (entry.listeners.size === 0) window.removeEventListener("message", onAnswer);
  }
  function onVisibility() {
    catchUp(entry);
  }
  entry.record = { ...state, refresh: entry.refresh };
  entries.set(id, entry);
  return entry;
}

/**
 * A data source the page declares, as {value, asOf, fresh, updating, error?, status, refresh}.
 * It starts as the declared snapshot. Where the host can fetch it live, the host reads it for the
 * person viewing the page and the value is replaced. The host refreshes it when the server signals
 * that the declared `refreshSeconds` have passed; the page times nothing, and catches up when it
 * returns to view. A failed refresh keeps the last good value.
 */
export function useSource(id: string, options?: { refreshSeconds?: number }): SourceRecord {
  const entry = entryFor(id);
  const seconds = options?.refreshSeconds;
  useEffect(() => {
    entry.optionSeconds = typeof seconds === "number" ? seconds : undefined;
  }, [entry, seconds]);
  return useSyncExternalStore(
    entry.subscribe,
    () => entry.record,
    () => entry.record,
  );
}
