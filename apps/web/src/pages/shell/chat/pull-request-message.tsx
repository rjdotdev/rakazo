import type { PullRequestPreviews } from "@rakazo/chat-ui/web";
import {
  invalidatePullRequestPreviews,
  PullRequestPreviewsContext,
  usePullRequestPreview,
  usePullRequestPreviews,
} from "@rakazo/chat-ui/web";
import { cn } from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { use, useMemo } from "react";
import { PullRequestCard } from "../../../components/messages/PullRequestCard";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { integrationChanges } from "../../../lib/query/space-changes";
import { useEventListener } from "../../../lib/use-event-listener";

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

export function TranscriptPullRequestProvider({
  rpc,
  meId,
  children,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  meId: string | undefined;
  children: ReactNode;
}) {
  const value = useMemo<PullRequestPreviews | null>(() => {
    const loadPullRequest = rpc.links?.pullRequest;
    if (!loadPullRequest) return null;
    return {
      endpoint: `${meId ?? ""}:${rpcScope(rpc)}`,
      load: (url) => loadPullRequest({ url }),
      renderCard: (preview) => <PullRequestCard preview={preview} />,
    };
  }, [rpc, meId]);
  const active = Boolean(value);
  useEventListener(active ? integrationChanges : null, "change", invalidatePullRequestPreviews);
  useEventListener(
    active && typeof window !== "undefined" ? window : null,
    "focus",
    invalidatePullRequestPreviews,
  );
  return (
    <PullRequestPreviewsContext.Provider value={value}>
      {children}
    </PullRequestPreviewsContext.Provider>
  );
}

export function SolePullRequestMessage({
  url,
  side,
  hoverActions,
  fallback,
}: {
  url: string;
  side: "start" | "end";
  hoverActions: ReactNode;
  fallback: ReactNode;
}) {
  const source = use(PullRequestPreviewsContext);
  const preview = usePullRequestPreview(source?.renderCard ? url : undefined);
  if (!preview || !source?.renderCard) return fallback;
  return (
    <div
      className={cn(
        "relative flex w-fit max-w-full items-end gap-1.5 [@media(hover:none)]:w-full [@media(hover:none)]:flex-wrap",
        side === "end" ? "justify-end" : "justify-start",
      )}
    >
      {source.renderCard(preview)}
      {hoverActions}
    </div>
  );
}

export function PullRequestCardList({
  urls,
  align,
}: {
  urls: readonly string[];
  align: "start" | "end";
}) {
  const source = use(PullRequestPreviewsContext);
  const previews = usePullRequestPreviews(source?.renderCard ? urls : []);
  if (!source?.renderCard || previews.length === 0) return null;
  return (
    <div
      className={cn(
        "flex max-w-full flex-col gap-2",
        align === "end" ? "items-end" : "items-start",
      )}
    >
      {previews.map((preview) => (
        <div key={preview.url} className="max-w-full">
          {source.renderCard?.(preview)}
        </div>
      ))}
    </div>
  );
}
