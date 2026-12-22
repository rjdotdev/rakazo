import { Trans } from "@lingui/react/macro";
import { useExternalLinkOpener } from "@rakazo/chat-ui/web";
import { Badge, cn } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { useSpaceQueries } from "../../lib/query/query";

const STATES = {
  open: {
    Icon: GitPullRequest,
    fill: "bg-success-fill",
    label: <Trans context="pull request">Open</Trans>,
  },
  draft: {
    Icon: GitPullRequestDraft,
    fill: "bg-draft-fill",
    label: <Trans context="pull request">Draft</Trans>,
  },
  merged: {
    Icon: GitMerge,
    fill: "bg-merged-fill",
    label: <Trans context="pull request">Merged</Trans>,
  },
  closed: {
    Icon: GitPullRequestClosed,
    fill: "bg-destructive-fill",
    label: <Trans context="pull request">Closed</Trans>,
  },
};

/** Draws a card in place of `children` when `text` is only a link to a readable pull request. */
export function PullRequestLink({ text, children }: { text?: string; children: ReactNode }) {
  const url = text?.trim();
  // The server decides what is a pull request; only a whole canonical link is worth asking about.
  return url?.startsWith("https://") && URL.canParse(url) && new URL(url).href === url ? (
    <PullRequestCard url={url}>{children}</PullRequestCard>
  ) : (
    children
  );
}

function PullRequestCard({ url, children }: { url: string; children: ReactNode }) {
  const queries = useSpaceQueries();
  const { data } = useQuery({
    ...queries.links.pullRequest.queryOptions({ input: { url } }),
    staleTime: 5 * 60_000,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
  });
  const { open, dialog } = useExternalLinkOpener();
  if (!data) return children;
  const { Icon, fill, label } = STATES[data.state];
  const openLink = (event: MouseEvent) => {
    if (event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    open(url);
  };
  return (
    <>
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        data-testid="pull-request-card"
        className="flex w-[min(22rem,70vw)] max-w-full flex-col gap-2 py-0.5 text-body text-inherit no-underline"
        onClick={openLink}
        onAuxClick={openLink}
      >
        <span className="line-clamp-2 text-body-lg font-medium wrap-anywhere" dir="auto">
          {data.title}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-body-sm">
          <Badge className={cn("text-white", fill)}>
            <Icon aria-hidden="true" data-icon="inline-start" />
            {label}
          </Badge>
          <span className="min-w-0 truncate opacity-70" dir="ltr">
            {data.repository} #{data.number}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-2 text-caption opacity-70">
          <span className="shrink-0 font-medium" dir="ltr">
            {data.author}
          </span>
          <span className="flex min-w-0 gap-1 font-mono" dir="ltr">
            <span className="truncate">{data.headBranch}</span>
            <span className="max-w-1/2 shrink-0 truncate">→ {data.baseBranch}</span>
          </span>
          <span className="ms-auto shrink-0 ps-2 font-mono tabular-nums" dir="ltr">
            +{data.additions} −{data.deletions}
          </span>
        </span>
      </a>
      {dialog}
    </>
  );
}
