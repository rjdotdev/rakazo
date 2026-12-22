import { Trans } from "@lingui/react/macro";
import type { MessageBlock } from "@rakazo/contracts";
import { BuiCard } from "../../../components/ai/primitives";

/** What teammates answered. Their words are shown quoted, as text only. */
export function TeammateRepliesCard({
  block,
}: {
  block: Extract<MessageBlock, { kind: "teammate_replies" }>;
}) {
  return (
    <BuiCard data-testid="teammate-replies" className="grid min-w-0 gap-3 px-4 py-3">
      <div className="font-medium text-label">
        <Trans>Teammate replies</Trans>
      </div>
      {block.summary ? (
        <p dir="auto" className="whitespace-pre-wrap wrap-anywhere text-body">
          {block.summary}
        </p>
      ) : null}
      {block.replies.map((reply) => (
        <div key={reply.name} className="grid min-w-0 gap-1">
          <div className="wrap-anywhere text-caption text-muted-foreground">{reply.name}</div>
          {reply.state === "answered" ? (
            <blockquote
              dir="auto"
              className="whitespace-pre-wrap wrap-anywhere border-l-2 border-border pl-3 text-body"
            >
              {reply.text}
            </blockquote>
          ) : (
            <div className="text-body text-muted-foreground">
              {reply.state === "no_answer" ? (
                <Trans>No answer</Trans>
              ) : reply.state === "not_sent" ? (
                <Trans>Not sent</Trans>
              ) : (
                <Trans>Could not confirm it was sent</Trans>
              )}
            </div>
          )}
        </div>
      ))}
    </BuiCard>
  );
}
