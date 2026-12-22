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
    tone: "text-success",
    label: <Trans context="pull request">Open</Trans>,
  },
  draft: {
    Icon: GitPullRequestDraft,
    tone: "opacity-70",
    label: <Trans context="pull request">Draft</Trans>,
  },
  merged: {
    Icon: GitMerge,
    tone: "",
    label: <Trans context="pull request">Merged</Trans>,
  },
  closed: {
    Icon: GitPullRequestClosed,
    tone: "text-destructive",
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
  const { Icon, tone, label } = STATES[data.state];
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
        className="flex w-[min(22rem,70vw)] max-w-full flex-col gap-1.5 text-body text-inherit no-underline"
        onClick={openLink}
        onAuxClick={openLink}
      >
        <span className="flex min-w-0 items-center gap-2 text-body-sm">
          <Icon aria-hidden="true" className={cn("size-4 shrink-0", tone)} strokeWidth={1.75} />
          <span className="min-w-0 truncate opacity-70" dir="ltr">
            {data.repository} #{data.number}
          </span>
          <span className={cn("ms-auto shrink-0 font-medium", tone)}>{label}</span>
        </span>
        <span className="line-clamp-2 font-medium wrap-anywhere" dir="auto">
          {data.title}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-caption">
          <span className="shrink-0 font-medium" dir="ltr">
            {data.author}
          </span>
          <span className="min-w-0 truncate font-mono opacity-70" dir="ltr">
            {data.headBranch} → {data.baseBranch}
          </span>
          <span className="ms-auto flex shrink-0 gap-1 font-mono tabular-nums" dir="ltr">
            <Badge variant="secondary" className="bg-success/10 font-mono text-success">
              +{data.additions}
            </Badge>
            <Badge variant="secondary" className="bg-destructive/10 font-mono text-destructive">
              −{data.deletions}
            </Badge>
          </span>
        </span>
      </a>
      {dialog}
    </>
  );
}
