import type { PullRequestLinkEntry, PullRequestPreviews } from "@rakazo/chat-ui/web";
import { PullRequestPreviewsContext } from "@rakazo/chat-ui/web";
import type { PullRequestPreviewAnswer } from "@rakazo/contracts";
import { parsePullRequestUrl, pullRequestCacheId } from "@rakazo/contracts";
import { isRetryableError, refreshQueriesAfterSignal, retryDelayMs } from "@rakazo/core";
import { cn } from "@rakazo/ui-web";
import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import { QueryClientContext, useQueries } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useCallback, useContext, useMemo } from "react";
import { PullRequestCard } from "../../../components/messages/PullRequestCard";
import type { SpaceQueries } from "../../../lib/query/query";
import { spaceQueries, useQueryUserId } from "../../../lib/query/query";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { selectedSpaceId } from "../../../lib/query/rpc";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";
import { useEventListener } from "../../../lib/use-event-listener";

const FOUND_TTL_MS = 5 * 60 * 1000;
const MISSING_TTL_MS = 60 * 1000;
const BUSY_RETRY_MS = 10_000;
const MAX_RETRY_AFTER_MS = 60_000;

class PullRequestRetryError extends Error {
  readonly cooldownUntil: number | undefined;
  constructor(readonly retryAfterMs: number | undefined) {
    super("Pull request preview retry requested");
    this.cooldownUntil = retryAfterMs !== undefined ? Date.now() + retryAfterMs : undefined;
  }
}

type PullRequestLoader = (url: string, signal?: AbortSignal) => Promise<PullRequestPreviewAnswer>;

function isCoolingDown(query: { state: { error: unknown; fetchFailureReason: unknown } }): boolean {
  const reason = query.state.error ?? query.state.fetchFailureReason;
  return (
    reason instanceof PullRequestRetryError &&
    reason.cooldownUntil !== undefined &&
    reason.cooldownUntil > Date.now()
  );
}

function shouldRetry(failures: number, error: unknown): boolean {
  return failures < 1 && (error instanceof PullRequestRetryError || isRetryableError(error));
}

function retryDelay(_failures: number, error: unknown): number {
  if (error instanceof PullRequestRetryError) {
    return error.retryAfterMs === undefined
      ? BUSY_RETRY_MS
      : Math.min(Math.max(error.retryAfterMs, 1_000), MAX_RETRY_AFTER_MS);
  }
  return retryDelayMs(error, BUSY_RETRY_MS);
}

function toEntry(href: string): PullRequestLinkEntry | null {
  const trimmed = href.trim();
  const ref = parsePullRequestUrl(trimmed);
  if (!ref) return null;
  return { href: trimmed, canonicalUrl: ref.url, id: pullRequestCacheId(ref) };
}

function PullRequestCards({
  entries,
  paused,
  queries,
  load,
  fallback,
  side,
  hoverActions,
  className,
}: {
  entries: readonly PullRequestLinkEntry[];
  paused: boolean;
  queries: SpaceQueries;
  load: PullRequestLoader;
  fallback?: ReactNode;
  side?: "start" | "end";
  hoverActions?: ReactNode;
  className?: string;
}) {
  const results = useQueries({
    queries: entries.map((entry) => ({
      queryKey: queries.links.pullRequest.queryKey({
        input: { url: entry.canonicalUrl.toLowerCase() },
      }),
      enabled: !paused,
      staleTime: (query: { state: { data?: PullRequestPreviewAnswer } }) =>
        query.state.data?.preview ? FOUND_TTL_MS : MISSING_TTL_MS,
      refetchOnMount: true,
      // Window focus is handled explicitly below so Electron refocus cancels stale reads.
      refetchOnWindowFocus: false,
      retryOnMount: false,
      retry: shouldRetry,
      retryDelay,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const answer = await load(entry.canonicalUrl, signal);
        if (answer.retry) throw new PullRequestRetryError(answer.retryAfterMs);
        return answer;
      },
    })),
  });

  if (paused) return fallback ?? null;
  const resolved = entries.flatMap((entry, index) => {
    const result = results[index];
    const preview =
      result && !result.isError && result.failureCount === 0 ? result.data?.preview : undefined;
    return preview ? [{ entry, preview }] : [];
  });
  const first = resolved[0];
  if (!first) return fallback ?? null;

  if (fallback !== undefined) {
    if (side) {
      return (
        <div
          className={cn(
            "relative flex w-fit max-w-full items-end gap-1.5 [@media(hover:none)]:w-full [@media(hover:none)]:flex-wrap",
            side === "end" ? "justify-end" : "justify-start",
          )}
        >
          <PullRequestCard preview={first.preview} href={first.entry.href} />
          {hoverActions}
        </div>
      );
    }
    return (
      <div className="my-1">
        <PullRequestCard preview={first.preview} href={first.entry.href} />
      </div>
    );
  }

  return (
    <div className={className}>
      {resolved.map(({ entry, preview }) => (
        <div key={entry.id} className="max-w-full">
          <PullRequestCard preview={preview} href={entry.href} />
        </div>
      ))}
    </div>
  );
}

function SolePullRequestCard({
  href,
  paused,
  fallback,
  side,
  hoverActions,
  queries,
  load,
}: {
  href: string;
  paused: boolean;
  fallback: ReactNode;
  side?: "start" | "end";
  hoverActions?: ReactNode;
  queries: SpaceQueries;
  load: PullRequestLoader;
}) {
  const entries = useMemo(() => {
    const entry = toEntry(href);
    return entry ? [entry] : [];
  }, [href]);
  return (
    <PullRequestCards
      entries={entries}
      paused={paused}
      queries={queries}
      load={load}
      fallback={fallback}
      side={side}
      hoverActions={hoverActions}
    />
  );
}

function ScopedPullRequestProvider({
  queryClient,
  queries,
  loadPullRequest,
  children,
}: {
  queryClient: QueryClient;
  queries: SpaceQueries;
  loadPullRequest: NonNullable<ReturnType<typeof createSpaceRpc>["links"]>["pullRequest"];
  children: ReactNode;
}) {
  const value = useMemo<PullRequestPreviews>(() => {
    const load: PullRequestLoader = (url, signal) => loadPullRequest({ url }, { signal });
    return {
      renderSole: (props) => <SolePullRequestCard {...props} queries={queries} load={load} />,
      renderList: ({ entries, paused, className = "my-2 flex flex-col gap-2" }) => (
        <PullRequestCards
          entries={entries}
          paused={paused}
          queries={queries}
          load={load}
          className={className}
        />
      ),
    };
  }, [loadPullRequest, queries]);

  const refreshOnFocus = useCallback(() => {
    const filters: QueryFilters = {
      queryKey: queries.links.pullRequest.key({ type: "query" }),
      predicate: (query) => !isCoolingDown(query),
    };
    void refreshQueriesAfterSignal(queryClient, filters);
  }, [queryClient, queries]);

  useEventListener(typeof window !== "undefined" ? window : null, "focus", refreshOnFocus);

  return (
    <PullRequestPreviewsContext.Provider value={value}>
      {children}
    </PullRequestPreviewsContext.Provider>
  );
}

function ActiveTranscriptPullRequestProvider({
  queryClient,
  loadPullRequest,
  meId,
  children,
}: {
  queryClient: QueryClient;
  loadPullRequest: NonNullable<ReturnType<typeof createSpaceRpc>["links"]>["pullRequest"];
  meId: string | undefined;
  children: ReactNode;
}) {
  const queryUserId = useQueryUserId();
  const boundSpaceId = useBoundSpaceId();
  const userId = meId ?? queryUserId ?? null;
  const spaceId = boundSpaceId === undefined ? selectedSpaceId() : boundSpaceId;
  // Never fetch or read through a shared blank user/space cache bucket.
  const queries = useMemo(
    () => (userId && spaceId ? spaceQueries(userId, spaceId) : null),
    [userId, spaceId],
  );
  if (!queries) return children;
  return (
    <ScopedPullRequestProvider
      queryClient={queryClient}
      queries={queries}
      loadPullRequest={loadPullRequest}
    >
      {children}
    </ScopedPullRequestProvider>
  );
}

export function TranscriptPullRequestProvider({
  rpc,
  meId,
  children,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  meId: string | undefined;
  children?: ReactNode;
}) {
  const queryClient = useContext(QueryClientContext);
  const loadPullRequest = rpc.links?.pullRequest;
  if (!queryClient || !loadPullRequest) return children;
  return (
    <ActiveTranscriptPullRequestProvider
      queryClient={queryClient}
      loadPullRequest={loadPullRequest}
      meId={meId}
    >
      {children}
    </ActiveTranscriptPullRequestProvider>
  );
}

export function SolePullRequestMessage({
  href,
  side,
  hoverActions,
  fallback,
}: {
  href: string;
  side: "start" | "end";
  hoverActions: ReactNode;
  fallback: ReactNode;
}) {
  const previews = useContext(PullRequestPreviewsContext);
  if (!previews) return fallback;
  return previews.renderSole({ href, paused: false, fallback, side, hoverActions });
}

export function PullRequestCardList({ entries }: { entries: readonly PullRequestLinkEntry[] }) {
  const previews = useContext(PullRequestPreviewsContext);
  if (!previews || entries.length === 0) return null;
  return previews.renderList({
    entries,
    paused: false,
    className: "flex max-w-full flex-col items-end gap-2",
  });
}
