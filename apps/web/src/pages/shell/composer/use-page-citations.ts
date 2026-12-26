import { useLingui } from "@lingui/react/macro";
import type { PageEditInput } from "@rakazo/contracts";
import { MAX_REPLY_QUOTES } from "@rakazo/contracts";
import type { PageCitation, WaitingPageComment } from "@rakazo/core";
import { citationKey, isPageComment, pageCitationText, pageEditInput } from "@rakazo/core";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { draftPageComments } from "../../../lib/composer/composer-draft";
import type { PageSession } from "../../../lib/pages/pages";

const isPassage = (quote: PageCitation) => !isPageComment(quote);

export function usePageCitations(
  draftKey: string,
  session: PageSession | null,
  markEdited: () => void,
) {
  const { t } = useLingui();
  const waiting = draftPageComments(draftKey);
  const { citations: all, send, edits } = useSyncExternalStore(waiting.subscribe, waiting.get);
  const quotes = all.filter(isPassage);
  const comments = all.filter(isPageComment);
  // The draft store can render a new chip before a separate state update reaches it.
  const [restored] = useState(all);
  const [full, setFull] = useState(false);
  function change(next: PageCitation[]) {
    markEdited();
    setFull(false);
    waiting.setCitations(next);
  }
  const replace = (from: PageCitation, to?: PageCitation) =>
    change(all.flatMap((q) => (q === from ? (to ?? []) : q)));
  const add = useEffectEvent((citation: PageCitation) => {
    const current = waiting.get().citations;
    if (current.some((q) => citationKey(q) === citationKey(citation))) return;
    if (current.filter(isPassage).length >= MAX_REPLY_QUOTES) {
      setFull(true);
      return;
    }
    change([...current, citation]);
  });
  useEffect(() => session?.subscribeCitations((citation) => add(citation)), [session]);
  // A comment written on the page changes the message as typing in the composer does.
  const seen = useRef({ waiting, edits });
  const edited = useEffectEvent(() => {
    const before = seen.current;
    seen.current = { waiting, edits };
    if (before.waiting === waiting && before.edits !== edits) markEdited();
  });
  useEffect(() => edited(), [waiting, edits]);
  return {
    waiting: all.length > 0,
    items: quotes.map((q) => ({
      key: citationKey(q),
      autoOpen: !restored.includes(q),
      author: q.anchor.section,
      text: q.text,
      comment: q.comment,
    })),
    limit: full ? t`A reply can quote up to ${MAX_REPLY_QUOTES} passages.` : null,
    comment: (index: number, comment: string) =>
      replace(quotes[index]!, { ...quotes[index]!, comment }),
    remove: (index: number) => replace(quotes[index]!),
    clear: () => change(comments),
    comments: {
      items: comments,
      edit: (comment: WaitingPageComment, text: string) =>
        replace(comment, { ...comment, comment: text }),
      remove: (comment: WaitingPageComment) => replace(comment),
      /** A comment emptied while editing it is one taken back. */
      dropEmpty() {
        if (comments.some((q) => !q.comment?.trim()))
          change(all.filter((q) => isPassage(q) || q.comment?.trim()));
      },
    },
    /** Comments that cannot go out as they are; a repeat of a send that may have arrived can. */
    held: (payload: string) =>
      Boolean(send && !send.unanswered) ||
      comments.some((q) => !q.comment?.trim()) ||
      (comments.some((q) => q.lost) && waiting.unansweredNonce(payload) === null),
    appendTo: (text: string, pageId?: string) =>
      all.length ? [text, pageCitationText(all, pageId)].filter(Boolean).join("\n\n") : text,
    sendArgs(imageHandling?: "file"): [imageHandling?: "file", pageEdit?: PageEditInput] {
      const pageEdit = pageEditInput(comments);
      return pageEdit ? [imageHandling, pageEdit] : imageHandling ? [imageHandling] : [];
    },
    unansweredNonce: (payload: string) =>
      comments.length ? waiting.unansweredNonce(payload) : null,
    begin(nonce: string, payload: string) {
      if (all.length) waiting.beginSend(nonce, payload);
    },
    unanswered: waiting.unanswered,
    accepted() {
      if (!all.length) return;
      setFull(false);
      waiting.accepted(all);
    },
  };
}
