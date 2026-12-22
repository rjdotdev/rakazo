import { useLingui } from "@lingui/react/macro";
import type { MessageBlock } from "@rakazo/contracts";
import { teammateRepliesTitle, teammateUnansweredLabel } from "@rakazo/i18n/teammate-replies";
import { BuiCard } from "../../../components/ai/primitives";

/** What teammates answered. Their words are shown quoted, as text only. */
export function TeammateRepliesCard({
  block,
}: {
  block: Extract<MessageBlock, { kind: "teammate_replies" }>;
}) {
  // Re-renders the shared labels when the language changes.
  useLingui();
  return (
    <BuiCard data-testid="teammate-replies" className="grid min-w-0 gap-3 px-4 py-3">
      <div className="font-medium text-label">{teammateRepliesTitle()}</div>
      {block.summary ? (
        <p dir="auto" className="whitespace-pre-wrap wrap-anywhere text-body">
          {block.summary}
        </p>
      ) : null}
      {block.replies.map((reply, index) => (
        <div key={`${index}:${reply.name}`} className="grid min-w-0 gap-1">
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
              {teammateUnansweredLabel(reply.state)}
            </div>
          )}
        </div>
      ))}
    </BuiCard>
  );
}
