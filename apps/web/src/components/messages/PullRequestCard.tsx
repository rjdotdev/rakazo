import { Trans } from "@lingui/react/macro";
import { useExternalLinkOpener } from "@rakazo/chat-ui/web";
import type { PullRequestPreview, PullRequestStatus } from "@rakazo/contracts";
import { parsePullRequestUrl } from "@rakazo/contracts";
import { Badge, cn } from "@rakazo/ui-web";
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import type { MouseEvent } from "react";
import { ChatCard } from "./ChatCard";

function statusIcon(status: PullRequestStatus) {
  if (status === "merged") return GitMerge;
  if (status === "closed") return GitPullRequestClosed;
  if (status === "draft") return GitPullRequestDraft;
  return GitPullRequest;
}

function statusClass(status: PullRequestStatus): string {
  if (status === "open") return "text-success";
  if (status === "closed") return "text-destructive";
  if (status === "merged") return "text-foreground";
  return "text-muted-foreground";
}

function statusLabel(status: PullRequestStatus) {
  if (status === "open") return <Trans>open</Trans>;
  if (status === "draft") return <Trans>draft</Trans>;
  if (status === "merged") return <Trans>merged</Trans>;
  return <Trans>closed</Trans>;
}

export function PullRequestCard({ preview, href }: { preview: PullRequestPreview; href?: string }) {
  const { open, dialog } = useExternalLinkOpener();
  const targetUrl = href && parsePullRequestUrl(href) ? href : preview.url;
  const Icon = statusIcon(preview.status);
  const hold = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    open(targetUrl);
  };
  return (
    <>
      <a
        href={targetUrl}
        target="_blank"
        rel="noreferrer noopener"
        className="block max-w-full no-underline"
        onClick={hold}
        onAuxClick={hold}
      >
        <ChatCard
          size="md"
          data-testid="pull-request-card"
          className="flex w-88 max-w-full flex-col gap-2 border border-border px-4 py-3 text-body text-foreground"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Icon
              aria-hidden="true"
              className={cn("size-4 shrink-0", statusClass(preview.status))}
              strokeWidth={1.75}
            />
            <span className="min-w-0 truncate text-body-sm text-muted-foreground" dir="ltr">
              {preview.repository} #{preview.number}
            </span>
            <Badge
              variant="secondary"
              className={cn("ms-auto shrink-0", statusClass(preview.status))}
            >
              {statusLabel(preview.status)}
            </Badge>
          </div>
          <div
            className="line-clamp-2 min-w-0 font-medium text-foreground wrap-anywhere"
            dir="auto"
          >
            {preview.title}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-body-sm text-muted-foreground">
            <span className="shrink-0 font-medium" dir="ltr">
              {preview.author}
            </span>
            <span className="min-w-0 truncate font-mono text-caption" dir="ltr">
              {preview.headBranch} → {preview.baseBranch}
            </span>
            <span className="ms-auto flex shrink-0 items-center gap-1 font-mono text-caption tabular-nums">
              <Badge variant="secondary" className="bg-success/10 font-mono text-success">
                +{preview.additions}
              </Badge>
              <Badge variant="secondary" className="bg-destructive/10 font-mono text-destructive">
                −{preview.deletions}
              </Badge>
            </span>
          </div>
        </ChatCard>
      </a>
      {dialog}
    </>
  );
}
