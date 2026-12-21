import type { PullRequestLinkEntry, PullRequestPreviews } from "@rakazo/chat-ui/web";
import { PullRequestPreviewsContext } from "@rakazo/chat-ui/web";
import type { PullRequestPreviewAnswer } from "@rakazo/contracts";
import { parsePullRequestUrl, pullRequestCacheId } from "@rakazo/contracts";
import { isRetryableError, refreshQueriesAfterSignal, retryDelayMs } from "@rakazo/core";
import { cn } from "@rakazo/ui-web";
import type { QueryClient, QueryFilters, QueryKey } from "@tanstack/react-query";
import { QueryClientContext, useQueries, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createContext, useCallback, useContext, useMemo } from "react";
import { PullRequestCard } from "../../../components/messages/PullRequestCard";
import { useQueryUserId } from "../../../lib/query/query";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { selectedSpaceId } from "../../../lib/query/rpc";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";
import { useEventListener } from "../../../lib/use-event-listener";

const FOUND_TTL_MS = 5 * 60 * 1000;
const MISSING_TTL_MS = 60 * 1000;
const BUSY_RETRY_MS = 10_000;
const MAX_RETRY_AFTER_MS = 60_000;

const rpcScopes = new WeakMap<object, string>();
let nextRpcScope = 0;

function rpcScope(client: object): string {
  let scope = rpcScopes.get(client);
  if (!scope) {
    nextRpcScope += 1;
    scope = String(nextRpcScope);
    rpcScopes.set(client, scope);
  }
  return scope;
}

class PullRequestRetryError extends Error {
  readonly cooldownUntil: number | undefined;
  constructor(readonly retryAfterMs: number | undefined) {
    super("Pull request preview retry requested");
    this.cooldownUntil = retryAfterMs !== undefined ? Date.now() + retryAfterMs : undefined;
  }
}

type PullRequestQueryScope = {
  userId: string;
  spaceId: string;
  rpcScopeId: string;
  load(url: string, signal?: AbortSignal): Promise<PullRequestPreviewAnswer>;
};

const PullRequestQueryScopeContext = createContext<PullRequestQueryScope | null>(null);

function queryKeyFor(scope: PullRequestQueryScope, cacheId: string) {
  return [
    [`user:${scope.userId}`, `space:${scope.spaceId}`, "links", "pullRequest"],
    { input: { id: cacheId }, scope: scope.rpcScopeId },
  ] as const;
}

function isScopedPullRequestKey(queryKey: QueryKey, userId: string, spaceId: string): boolean {
  const path = queryKey[0];
  return (
    Array.isArray(path) &&
    path[0] === `user:${userId}` &&
    path[1] === `space:${spaceId}` &&
    path[2] === "links" &&
    path[3] === "pullRequest"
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

function previewQueryOptions(
  scope: PullRequestQueryScope,
  entry: PullRequestLinkEntry | null,
  paused: boolean,
) {
  return {
    queryKey: queryKeyFor(scope, entry?.id ?? ""),
    enabled: !paused && entry !== null,
    staleTime: (query: { state: { data?: PullRequestPreviewAnswer } }) =>
      query.state.data?.preview ? FOUND_TTL_MS : MISSING_TTL_MS,
    refetchOnMount: true,
    retryOnMount: false,
    retry: shouldRetry,
    retryDelay,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const answer = await scope.load(entry!.canonicalUrl, signal);
      if (answer.retry) throw new PullRequestRetryError(answer.retryAfterMs);
      return answer;
    },
  };
}

function toEntry(href: string): PullRequestLinkEntry | null {
  const trimmed = href.trim();
  const ref = parsePullRequestUrl(trimmed);
  if (!ref) return null;
  return { href: trimmed, canonicalUrl: ref.url, id: pullRequestCacheId(ref) };
}

function SolePullRequestView({
  href,
  paused,
  fallback,
  scope,
  side,
  hoverActions,
}: {
  href: string;
  paused: boolean;
  fallback: ReactNode;
  scope: PullRequestQueryScope;
  side?: "start" | "end";
  hoverActions?: ReactNode;
}) {
  const entry = useMemo(() => toEntry(href), [href]);
  const query = useQuery(previewQueryOptions(scope, entry, paused));
  const preview =
    paused || !entry || query.isError || query.failureCount > 0
      ? null
      : (query.data?.preview ?? null);
  if (!preview || !entry) return fallback;
  if (side) {
    return (
      <div
        className={cn(
          "relative flex w-fit max-w-full items-end gap-1.5 [@media(hover:none)]:w-full [@media(hover:none)]:flex-wrap",
          side === "end" ? "justify-end" : "justify-start",
        )}
      >
        <PullRequestCard preview={preview} href={entry.href} />
        {hoverActions}
      </div>
    );
  }
  return (
    <div className="my-1">
      <PullRequestCard preview={preview} href={entry.href} />
    </div>
  );
}

function PullRequestCardsView({
  entries,
  paused,
  scope,
  className,
}: {
  entries: readonly PullRequestLinkEntry[];
  paused: boolean;
  scope: PullRequestQueryScope;
  className: string;
}) {
  const results = useQueries({
    queries: entries.map((entry) => previewQueryOptions(scope, entry, paused)),
  });
  if (paused) return null;
  const resolved = entries.flatMap((entry, index) => {
    const result = results[index];
    const preview =
      result && !result.isError && result.failureCount === 0 ? result.data?.preview : undefined;
    return preview ? [{ entry, preview }] : [];
  });
  if (resolved.length === 0) return null;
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

function ActiveTranscriptPullRequestProvider({
  queryClient,
  loadPullRequest,
  rpc,
  meId,
  children,
}: {
  queryClient: QueryClient;
  loadPullRequest: NonNullable<ReturnType<typeof createSpaceRpc>["links"]>["pullRequest"];
  rpc: ReturnType<typeof createSpaceRpc>;
  meId: string | undefined;
  children: ReactNode;
}) {
  const queryUserId = useQueryUserId();
  const boundSpaceId = useBoundSpaceId();
  const userId = meId ?? queryUserId ?? "";
  const spaceId = (boundSpaceId === undefined ? selectedSpaceId() : boundSpaceId) ?? "";

  const scope = useMemo<PullRequestQueryScope>(
    () => ({
      userId,
      spaceId,
      rpcScopeId: rpcScope(rpc),
      load: (url, signal) => loadPullRequest({ url }, { signal }),
    }),
    [loadPullRequest, rpc, userId, spaceId],
  );

  const value = useMemo<PullRequestPreviews>(
    () => ({
      renderSole: ({ href, paused, fallback }) => (
        <SolePullRequestView href={href} paused={paused} fallback={fallback} scope={scope} />
      ),
      renderList: ({ entries, paused }) => (
        <PullRequestCardsView
          entries={entries}
          paused={paused}
          scope={scope}
          className="my-2 flex flex-col gap-2"
        />
      ),
    }),
    [scope],
  );

  const refreshOnFocus = useCallback(() => {
    const filters: QueryFilters = {
      predicate: (query) => {
        if (!isScopedPullRequestKey(query.queryKey, scope.userId, scope.spaceId)) return false;
        const reason = query.state.error ?? query.state.fetchFailureReason;
        return !(
          reason instanceof PullRequestRetryError &&
          reason.cooldownUntil !== undefined &&
          reason.cooldownUntil > Date.now()
        );
      },
    };
    void refreshQueriesAfterSignal(queryClient, filters);
  }, [queryClient, scope]);

  useEventListener(typeof window !== "undefined" ? window : null, "focus", refreshOnFocus);

  return (
    <PullRequestQueryScopeContext.Provider value={scope}>
      <PullRequestPreviewsContext.Provider value={value}>
        {children}
      </PullRequestPreviewsContext.Provider>
    </PullRequestQueryScopeContext.Provider>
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
      rpc={rpc}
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
  const scope = useContext(PullRequestQueryScopeContext);
  if (!scope) return fallback;
  return (
    <SolePullRequestView
      href={href}
      paused={false}
      fallback={fallback}
      scope={scope}
      side={side}
      hoverActions={hoverActions}
    />
  );
}

export function PullRequestCardList({ entries }: { entries: readonly PullRequestLinkEntry[] }) {
  const scope = useContext(PullRequestQueryScopeContext);
  if (!scope || entries.length === 0) return null;
  return (
    <PullRequestCardsView
      entries={entries}
      paused={false}
      scope={scope}
      className="flex max-w-full flex-col items-end gap-2"
    />
  );
}
