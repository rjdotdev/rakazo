import { Plural } from "@lingui/react/macro";
import type { PageCommenting } from "../../lib/pages/use-page-commenting";

/**
 * The queued comments, counted on a filled pill in the docked composer, left of its send button,
 * which sends them. Comments being worked on are not counted: their blocks show the work.
 */
export function PageCommentPill({ commenting }: { commenting: PageCommenting }) {
  const waiting = commenting.comments.filter((comment) => !commenting.sending.includes(comment.id));
  if (!waiting.length) return null;
  return (
    <span
      data-testid="page-comment-pill"
      className="inline-flex h-8 shrink-0 items-center rounded-full bg-primary px-3 text-body-sm font-medium text-primary-foreground"
    >
      <Plural value={waiting.length} one="# comment" other="# comments" />
    </span>
  );
}
