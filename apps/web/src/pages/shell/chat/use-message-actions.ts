import type { ThreadMessage } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useCallback } from "react";
import { hasOpenDialog } from "../../../lib/platform/has-open-dialog";
import type { QuoteAnchor } from "../composer/quote-comment-pill";

/** Replying to, quoting and marking unread a message in the open chat's transcript. */
export function useMessageActions({
  activeId,
  groupId,
  replyToMessage,
  addQuote,
  focusComposer,
  quoteBlocked,
  markBotUnread,
  markGroupUnreadFrom,
}: {
  activeId: string | undefined;
  groupId: string | undefined;
  /** Replies to the whole message, replacing any quotes waiting in the composer. */
  replyToMessage: (message: ThreadMessage) => void;
  /**
   * Stacks an excerpt after any quotes already waiting in the composer; given an anchor, it also
   * asks for an optional comment there.
   */
  addQuote: (message: ThreadMessage, quote: string, anchor?: QuoteAnchor) => unknown;
  focusComposer: () => boolean;
  /** Something covers the chat (the computer, the drawer or a panel on a phone), so a quote waits. */
  quoteBlocked: boolean;
  markBotUnread: (id: string, messageId?: string) => Promise<unknown>;
  markGroupUnreadFrom: (groupId: string, messageId: string) => void;
}) {
  const quoteMessage = useCallback(
    (message: ThreadMessage, quote: string, anchor?: QuoteAnchor) => {
      if (quoteBlocked || hasOpenDialog(document, true)) return;
      addQuote(message, quote, anchor);
      // The comment pill takes the focus when it opens; without one the composer does.
      if (!anchor) focusComposer();
    },
    [addQuote, focusComposer, quoteBlocked],
  );
  const markMessageUnread = useCallback(
    (message: ThreadMessage) => {
      if (groupId) markGroupUnreadFrom(groupId, message.id);
      else if (activeId) void bestEffort("mark chat unread", markBotUnread(activeId, message.id));
    },
    [activeId, groupId, markBotUnread, markGroupUnreadFrom],
  );
  return { replyToMessage, quoteMessage, markMessageUnread };
}
