import { parsePullRequestUrl, pullRequestCacheId } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { createContext } from "react";

const MAX_PULL_REQUEST_CARDS_PER_BLOCK = 3;

export type PullRequestLinkEntry = {
  /** Original validated href from the message or link, preserving query and fragment. */
  href: string;
  /** Canonical pull request URL used for metadata lookup. */
  canonicalUrl: string;
  /** Case-insensitive canonical cache identity. */
  id: string;
};

export type PullRequestPreviews = {
  /** Renders a sole PR link card (or `fallback` while loading, paused, or unavailable). */
  renderSole(props: {
    href: string;
    paused: boolean;
    fallback: ReactNode;
    side?: "start" | "end";
    hoverActions?: ReactNode;
  }): ReactNode;
  /** Renders preview cards for inline PR links, preserving each entry's original validated href. */
  renderList(props: {
    entries: readonly PullRequestLinkEntry[];
    paused: boolean;
    className?: string;
  }): ReactNode;
};

export const PullRequestPreviewsContext = createContext<PullRequestPreviews | null>(null);

/** Deduplicated PR link entries by canonical identity, retaining each link's original validated href. */
export function extractUniquePullRequestEntries(
  hrefs: readonly string[],
  max = MAX_PULL_REQUEST_CARDS_PER_BLOCK,
): PullRequestLinkEntry[] {
  const seen = new Set<string>();
  const entries: PullRequestLinkEntry[] = [];
  for (const href of hrefs) {
    const trimmed = href.trim();
    const ref = parsePullRequestUrl(trimmed);
    if (!ref) continue;
    const id = pullRequestCacheId(ref);
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push({ href: trimmed, canonicalUrl: ref.url, id });
    if (entries.length >= max) break;
  }
  return entries;
}
