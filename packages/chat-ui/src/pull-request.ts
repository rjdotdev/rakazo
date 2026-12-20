import type { PullRequestPreview, PullRequestPreviewAnswer } from "@rakazo/contracts";
import { parsePullRequestUrl, pullRequestCacheId } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { LinkFaviconsPausedContext } from "./markdown";

const MAX_PULL_REQUEST_CARDS_PER_BLOCK = 3;

const MAX_CACHED_PREVIEWS = 200;
const FOUND_TTL_MS = 5 * 60 * 1000;
const MISSING_TTL_MS = 60 * 1000;
const FAILED_RETRY_MS = 5 * 60 * 1000;
const BUSY_RETRY_MS = 10_000;
const BUSY_RETRY_ATTEMPTS = 2;

export type PullRequestPreviews = {
  /** Cache scope for the active user, Space, and API client. */
  endpoint?: string;
  load(url: string): Promise<PullRequestPreviewAnswer>;
  renderCard?: (preview: PullRequestPreview) => ReactNode;
};

export const PullRequestPreviewsContext = createContext<PullRequestPreviews | null>(null);

type CachedPreview = {
  preview: PullRequestPreview | null;
  expiresAt: number;
};

type MountedEntry = {
  count: number;
  source: PullRequestPreviews;
  url: string;
  paused: boolean;
};

const previewCache = new Map<string, CachedPreview>();
const pendingPreviews = new Set<string>();
const failedPreviews = new Map<string, number>();
const busyRetries = new Map<string, ReturnType<typeof setTimeout>>();
const mountedLinks = new Map<string, MountedEntry>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setCachedPreview(key: string, preview: PullRequestPreview | null) {
  previewCache.delete(key);
  previewCache.set(key, {
    preview,
    expiresAt: Date.now() + (preview ? FOUND_TTL_MS : MISSING_TTL_MS),
  });
  while (previewCache.size > MAX_CACHED_PREVIEWS) {
    const oldest = previewCache.keys().next().value;
    if (oldest === undefined) break;
    previewCache.delete(oldest);
  }
  notify();
}

function cacheKey(source: PullRequestPreviews | null, normalizedId: string): string {
  return JSON.stringify([source?.endpoint ?? "", normalizedId]);
}

function readFreshPreview(key: string): PullRequestPreview | null {
  const entry = previewCache.get(key);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return entry.preview;
}

function trackLink(key: string, source: PullRequestPreviews, url: string, paused: boolean) {
  const existing = mountedLinks.get(key);
  if (existing) {
    existing.count += 1;
    existing.source = source;
    existing.url = url;
    existing.paused = existing.paused && paused;
  } else {
    mountedLinks.set(key, { count: 1, source, url, paused });
  }
  return () => {
    const current = mountedLinks.get(key);
    if (!current) return;
    current.count -= 1;
    if (current.count > 0) return;
    mountedLinks.delete(key);
    const timer = busyRetries.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      busyRetries.delete(key);
      pendingPreviews.delete(key);
    }
  };
}

function requestPreview(
  source: PullRequestPreviews,
  url: string,
  key: string,
  attempt: number,
  generation?: number,
) {
  pendingPreviews.add(key);
  const startGeneration = generation ?? cacheGeneration;
  source.load(url).then(
    (answer) => {
      // A newer invalidation happened while this request was in flight; re-read instead.
      if (startGeneration !== cacheGeneration) {
        pendingPreviews.delete(key);
        const mounted = mountedLinks.get(key);
        if (mounted && !mounted.paused) askForPreview(mounted.source, mounted.url, key);
        return;
      }
      const mounted = mountedLinks.has(key);
      if (answer.retry && mounted && attempt < BUSY_RETRY_ATTEMPTS) {
        busyRetries.set(
          key,
          setTimeout(() => {
            busyRetries.delete(key);
            requestPreview(source, url, key, attempt + 1, startGeneration);
          }, BUSY_RETRY_MS),
        );
        return;
      }
      pendingPreviews.delete(key);
      if (answer.retry) {
        if (mounted) failedPreviews.set(key, Date.now());
        return;
      }
      failedPreviews.delete(key);
      setCachedPreview(key, answer.preview);
    },
    () => {
      pendingPreviews.delete(key);
      if (startGeneration !== cacheGeneration) {
        const mounted = mountedLinks.get(key);
        if (mounted && !mounted.paused) askForPreview(mounted.source, mounted.url, key);
        return;
      }
      failedPreviews.set(key, Date.now());
    },
  );
}

let cacheGeneration = 0;

function askForPreview(source: PullRequestPreviews, url: string, key: string) {
  const cached = previewCache.get(key);
  if (cached) {
    if (cached.expiresAt > Date.now()) return;
    previewCache.delete(key);
  }
  if (pendingPreviews.has(key)) return;
  if (Date.now() - (failedPreviews.get(key) ?? -Infinity) < FAILED_RETRY_MS) return;
  requestPreview(source, url, key, 1);
}

/**
 * Drops cached pull request previews (for example after focus catch-up or an integration/policy
 * change) and re-requests any previews currently on screen.
 */
export function invalidatePullRequestPreviews(): void {
  cacheGeneration += 1;
  previewCache.clear();
  failedPreviews.clear();
  for (const timer of busyRetries.values()) clearTimeout(timer);
  busyRetries.clear();
  pendingPreviews.clear();
  notify();
  for (const [key, entry] of mountedLinks.entries()) {
    if (!entry.paused) askForPreview(entry.source, entry.url, key);
  }
}

/** Deduplicated canonical pull request URLs from a list of hrefs, capped for compact display. */
export function extractUniquePullRequestUrls(
  hrefs: readonly string[],
  max = MAX_PULL_REQUEST_CARDS_PER_BLOCK,
): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const href of hrefs) {
    const ref = parsePullRequestUrl(href);
    if (!ref) continue;
    const id = pullRequestCacheId(ref);
    if (seen.has(id)) continue;
    seen.add(id);
    urls.push(ref.url);
    if (urls.length >= max) break;
  }
  return urls;
}

export function usePullRequestPreview(href: string | undefined): PullRequestPreview | null {
  const source = useContext(PullRequestPreviewsContext);
  const paused = useContext(LinkFaviconsPausedContext);
  const ref = href ? parsePullRequestUrl(href) : null;
  const key = ref ? cacheKey(source, pullRequestCacheId(ref)) : "";
  const url = ref?.url;
  const snapshot = () => (source && key ? readFreshPreview(key) : null);
  const preview = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(
    () => (source && key && url ? trackLink(key, source, url, paused) : undefined),
    [source, key, url, paused],
  );
  useEffect(() => {
    if (source && !paused && url && key) askForPreview(source, url, key);
  }, [source, paused, url, key]);
  return preview;
}

export function usePullRequestPreviews(hrefs: readonly string[]): PullRequestPreview[] {
  const source = useContext(PullRequestPreviewsContext);
  const paused = useContext(LinkFaviconsPausedContext);
  const entryList = useMemo(() => {
    const unique = extractUniquePullRequestUrls(hrefs);
    return unique.map((url) => {
      const ref = parsePullRequestUrl(url)!;
      return { url: ref.url, id: pullRequestCacheId(ref) };
    });
  }, [hrefs]);
  const serialized = JSON.stringify(entryList);
  const snapshot = () => {
    if (!source || entryList.length === 0) return "";
    return JSON.stringify(entryList.map((entry) => readFreshPreview(cacheKey(source, entry.id))));
  };
  const raw = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (!source) return;
    const entries = JSON.parse(serialized) as Array<{ url: string; id: string }>;
    const releases = entries.map((entry) =>
      trackLink(cacheKey(source, entry.id), source, entry.url, paused),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [source, serialized, paused]);
  useEffect(() => {
    if (!source || paused) return;
    const entries = JSON.parse(serialized) as Array<{ url: string; id: string }>;
    for (const entry of entries) {
      askForPreview(source, entry.url, cacheKey(source, entry.id));
    }
  }, [source, paused, serialized]);
  return useMemo(() => {
    if (!raw) return [];
    return (JSON.parse(raw) as (PullRequestPreview | null)[]).filter(
      (item): item is PullRequestPreview => item !== null,
    );
  }, [raw]);
}
