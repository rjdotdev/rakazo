import { useLingui } from "@lingui/react/macro";
import type { PageEditInput } from "@rakazo/contracts";
import { MAX_REPLY_QUOTES } from "@rakazo/contracts";
import type { PageCitation, WaitingPageComment } from "@rakazo/core";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { draftPageComments } from "../../../lib/composer/composer-draft";
import { usePageCommentCode } from "../../../lib/pages/page-comments";
import type { PageSession } from "../../../lib/pages/pages";

const isPassage = (quote: PageCitation) => !quote.pick;
const isComment = (quote: PageCitation): quote is WaitingPageComment => !isPassage(quote);
const NONE: readonly PageCitation[] = [];
const never = () => () => {};

export function useDraftPageComments(draftKey: string) {
  usePageCommentCode();
  return draftPageComments(draftKey);
}

export function usePageCitations(
  draftKey: string,
  session: PageSession | null,
  markEdited: () => void,
) {
  const { t } = useLingui();
  const waiting = useDraftPageComments(draftKey);
  const Pill = usePageCommentCode()?.PageCommentPill;
  const state = useSyncExternalStore(waiting?.subscribe ?? never, () => waiting?.get());
  const { citations: all = NONE, edits } = state ?? {};
  const quotes = all.filter(isPassage);
  const comments = all.filter(isComment);
  // The draft store can render a new chip before a separate state update reaches it.
  const [restored] = useState(all);
  const [full, setFull] = useState(false);
  function change(next: PageCitation[]) {
    markEdited();
    setFull(false);
    waiting?.setCitations(next);
  }
  const replace = (from: PageCitation, to?: PageCitation) =>
    change(all.flatMap((q) => (q === from ? (to ?? []) : q)));
  const add = useEffectEvent((citation: PageCitation) => {
    if (waiting) setFull(!waiting.quote(citation));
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
      key: JSON.stringify([q.page.id, q.anchor, q.text]),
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
    comments,
    /** Shows those comments above the message. */
    Pill,
    held: (payload: string) => waiting?.held(payload) ?? false,
    appendTo: (text: string, pageId?: string) => waiting?.textWith(text, pageId) ?? text,
    sendArgs(imageHandling?: "file"): [imageHandling?: "file", pageEdit?: PageEditInput] {
      const pageEdit = waiting?.pageEdit();
      return pageEdit ? [imageHandling, pageEdit] : imageHandling ? [imageHandling] : [];
    },
    unansweredNonce: (payload: string) =>
      comments.length ? waiting?.unansweredNonce(payload) : null,
    begin(nonce: string, payload: string) {
      if (all.length) waiting?.beginSend(nonce, payload);
    },
    failed: (nonce: string) => waiting?.failed(nonce),
    accepted() {
      if (!all.length) return;
      setFull(false);
      waiting?.accepted(all);
    },
  };
}
