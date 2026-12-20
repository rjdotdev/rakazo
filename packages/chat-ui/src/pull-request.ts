import type { PullRequestPreview, PullRequestPreviewAnswer } from "@rakazo/contracts";
import { parsePullRequestUrl, pullRequestCacheId } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { LinkFaviconsPausedContext } from "./markdown";

const MAX_PULL_REQUEST_CARDS_PER_BLOCK = 3;

const MAX_CACHED_PREVIEWS = 200;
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

const previewCache = new Map<string, PullRequestPreview | null>();
const pendingPreviews = new Set<string>();
const failedPreviews = new Map<string, number>();
const busyRetries = new Map<string, ReturnType<typeof setTimeout>>();
const mountedLinks = new Map<string, number>();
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
  previewCache.set(key, preview);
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

function trackLink(key: string) {
  mountedLinks.set(key, (mountedLinks.get(key) ?? 0) + 1);
  return () => {
    const remaining = (mountedLinks.get(key) ?? 1) - 1;
    if (remaining > 0) {
      mountedLinks.set(key, remaining);
      return;
    }
    mountedLinks.delete(key);
    const timer = busyRetries.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      busyRetries.delete(key);
      pendingPreviews.delete(key);
    }
  };
}

function requestPreview(source: PullRequestPreviews, url: string, key: string, attempt: number) {
  pendingPreviews.add(key);
  source.load(url).then(
    (answer) => {
      const mounted = mountedLinks.has(key);
      if (answer.retry && mounted && attempt < BUSY_RETRY_ATTEMPTS) {
        busyRetries.set(
          key,
          setTimeout(() => {
            busyRetries.delete(key);
            requestPreview(source, url, key, attempt + 1);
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
      failedPreviews.set(key, Date.now());
    },
  );
}

function askForPreview(source: PullRequestPreviews, url: string, key: string) {
  if (previewCache.has(key) || pendingPreviews.has(key)) return;
  if (Date.now() - (failedPreviews.get(key) ?? -Infinity) < FAILED_RETRY_MS) return;
  requestPreview(source, url, key, 1);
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
  const snapshot = () => (source && key ? (previewCache.get(key) ?? null) : null);
  const preview = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => (source && key ? trackLink(key) : undefined), [source, key]);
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
    return JSON.stringify(
      entryList.map((entry) => previewCache.get(cacheKey(source, entry.id)) ?? null),
    );
  };
  const raw = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (!source) return;
    const entries = JSON.parse(serialized) as Array<{ url: string; id: string }>;
    const releases = entries.map((entry) => trackLink(cacheKey(source, entry.id)));
    return () => {
      for (const release of releases) release();
    };
  }, [source, serialized]);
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
