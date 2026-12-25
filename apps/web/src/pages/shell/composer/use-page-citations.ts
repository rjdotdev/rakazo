import { useLingui } from "@lingui/react/macro";
import type { PageEditInput } from "@rakazo/contracts";
import { MAX_REPLY_QUOTES } from "@rakazo/contracts";
import type { PageCitation, WaitingPageComment } from "@rakazo/core";
import { citationKey, isPageComment, pageCitationText, pageEditInput } from "@rakazo/core";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import {
  readDraftCitations,
  subscribeDraftCitations,
  writeDraftCitations,
} from "../../../lib/composer/composer-draft";
import type { PageSession } from "../../../lib/pages/pages";

/** Sends whose answer never came, so the same comments go out again as the same message. */
const unansweredSends = new Map<string, { nonce: string; payload: string }>();

const isPassage = (quote: PageCitation) => !isPageComment(quote);

/** What was sent, wherever its block has moved to since. */
const sentAs = (quote: PageCitation) =>
  isPageComment(quote)
    ? JSON.stringify([quote.page.id, quote.text, quote.comment, quote.pick.spot.hash])
    : quote;

export function usePageCitations(
  draftKey: string,
  session: PageSession | null,
  markEdited: () => void,
) {
  const { t } = useLingui();
  const all =
    useSyncExternalStore(
      (notify) => subscribeDraftCitations(draftKey, notify),
      () => readDraftCitations(draftKey),
    ) ?? [];
  const quotes = all.filter(isPassage);
  const comments = all.filter(isPageComment);
  // The draft store can render a new chip before a separate state update reaches it.
  const [restored] = useState(all);
  const [full, setFull] = useState(false);
  function change(next: PageCitation[]) {
    markEdited();
    setFull(false);
    writeDraftCitations(draftKey, next);
  }
  const replace = (from: PageCitation, to?: PageCitation) =>
    change(all.flatMap((q) => (q === from ? (to ?? []) : q)));
  const add = useEffectEvent((citation: PageCitation) => {
    const current = readDraftCitations(draftKey) ?? [];
    if (current.some((q) => citationKey(q) === citationKey(citation))) return;
    if (current.filter(isPassage).length >= MAX_REPLY_QUOTES) {
      setFull(true);
      return;
    }
    change([...current, citation]);
  });
  useEffect(() => session?.subscribeCitations((citation) => add(citation)), [session]);
  const edited = useEffectEvent((key: string) => {
    if (key === draftKey) markEdited();
  });
  useEffect(() => session?.comments.onEdited((key) => edited(key)), [session]);
  const signature = (payload: string) => JSON.stringify([payload, comments.map(sentAs)]);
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
      comments.some((q) => !q.comment?.trim()) ||
      (comments.some((q) => q.lost) &&
        unansweredSends.get(draftKey)?.payload !== signature(payload)),
    appendTo: (text: string, pageId?: string) =>
      all.length ? [text, pageCitationText(all, pageId)].filter(Boolean).join("\n\n") : text,
    sendArgs(imageHandling?: "file"): [imageHandling?: "file", pageEdit?: PageEditInput] {
      const pageEdit = pageEditInput(comments);
      return pageEdit ? [imageHandling, pageEdit] : imageHandling ? [imageHandling] : [];
    },
    unansweredNonce(payload: string) {
      const send = comments.length ? unansweredSends.get(draftKey) : undefined;
      return send?.payload === signature(payload) ? send.nonce : null;
    },
    unanswered(nonce: string, payload: string) {
      if (comments.length) unansweredSends.set(draftKey, { nonce, payload: signature(payload) });
    },
    accepted() {
      if (!all.length) return;
      setFull(false);
      unansweredSends.delete(draftKey);
      const sent = new Set(all.map(sentAs));
      const current = readDraftCitations(draftKey);
      if (current)
        writeDraftCitations(
          draftKey,
          current.filter((q) => !sent.has(sentAs(q))),
        );
      const pageEdit = pageEditInput(comments);
      if (pageEdit) session?.comments.sent(pageEdit);
    },
  };
}
