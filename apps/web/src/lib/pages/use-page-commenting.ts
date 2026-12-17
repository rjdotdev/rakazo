import { useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { PageCommentDraft, PageFrameAnchor, PageRect } from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RpcClient } from "../query/rpc";
import { readQueuedComments, writeQueuedComments } from "./page-comments";
import { ensurePageAiConsent, pageAskChat } from "./pages";

const APPLIED_SHOWN_MS = 6_000;

/** A block or words the owner picked, waiting for a note; `editing` names a queued comment. */
type CommentPick = {
  anchor: PageFrameAnchor;
  label: string;
  rect: PageRect;
  editing?: string;
};

type CommentPage = { id: string; version: number; botId: string | null; groupId: string | null };

/**
 * The owner's comment mode for one open page: the queue (kept on this device), the pick being
 * written, where the frame draws each queued block, and the send. Everything the bot does with
 * the comments happens on the server; this only shows what became of each one.
 */
export function usePageCommenting({
  rpc,
  page,
  onChanged,
}: {
  rpc: RpcClient;
  page: CommentPage | undefined;
  /** The page may have a new version: read it again. */
  onChanged: () => void;
}) {
  const { t } = useLingui();
  const pageId = page?.id;
  const [on, setOn] = useState(false);
  const [comments, setComments] = useState<PageCommentDraft[]>(() =>
    pageId ? readQueuedComments(pageId) : [],
  );
  const [pick, setPick] = useState<CommentPick | null>(null);
  const [rects, setRects] = useState<Record<string, PageRect | null>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<readonly string[]>([]);
  const [applied, setApplied] = useState<string | null>(null);
  useTimeout(() => setApplied(null), applied === null ? null : APPLIED_SHOWN_MS, applied);
  const turn = useRef<AbortController | null>(null);
  useEffect(() => () => turn.current?.abort(), []);

  const store = useCallback(
    (next: PageCommentDraft[]) => {
      setComments(next);
      if (pageId) writeQueuedComments(pageId, next);
    },
    [pageId],
  );
  const without = (ids: readonly string[], from: Record<string, string>) =>
    Object.fromEntries(Object.entries(from).filter(([id]) => !ids.includes(id)));

  const exit = useCallback(() => {
    setOn(false);
    setPick(null);
  }, []);
  const anchors = useMemo(
    () =>
      comments.map(({ id, anchor }) => {
        const { version: _version, ...found } = anchor;
        return { id, ...found };
      }),
    [comments],
  );

  const add = (note: string): PageCommentDraft | null => {
    const text = note.trim();
    if (!pick || !page || !text) return null;
    if (pick.editing) {
      const id = pick.editing;
      store(comments.map((comment) => (comment.id === id ? { ...comment, note: text } : comment)));
      setProblems((current) => without([id], current));
      setPick(null);
      return comments.find((comment) => comment.id === id) ?? null;
    }
    if (comments.length >= PAGE_COMMENTS_MAX) return null;
    const comment: PageCommentDraft = {
      id: newClientId(),
      anchor: { ...pick.anchor, version: page.version },
      label: pick.label,
      note: text,
    };
    store([...comments, comment]);
    setRects((current) => ({ ...current, [comment.id]: pick.rect }));
    setPick(null);
    return comment;
  };

  async function run(batch: PageCommentDraft[]) {
    const chat = page ? pageAskChat(page) : null;
    if (!page || !chat || !batch.length || sending.length) return;
    const ids = batch.map((comment) => comment.id);
    const controller = new AbortController();
    turn.current = controller;
    setSending(ids);
    setApplied(null);
    setProblems((current) => without(ids, current));
    const fail = (reason: string, only: readonly string[] = ids) =>
      setProblems((current) => ({
        ...current,
        ...Object.fromEntries(only.map((id) => [id, reason])),
      }));
    try {
      await ensurePageAiConsent(rpc, chat, controller.signal);
      const events = await rpc.pages.sendComments(
        {
          pageId: page.id,
          expectedVersion: page.version,
          comments: batch,
          clientNonce: newClientId(),
        },
        { signal: controller.signal },
      );
      let lost: string[] = [];
      let ended = false;
      for await (const event of events) {
        if (event.kind === "lost") {
          lost = event.ids;
          fail(t`This part of the page changed, so the comment can't find it.`, lost);
        } else if (event.kind === "stale") {
          ended = true;
          fail(t`The page changed first. Check your comments, then send them again.`);
          onChanged();
        } else if (event.kind === "edited") {
          ended = true;
          store(
            readQueued().filter(
              (comment) => !ids.includes(comment.id) || lost.includes(comment.id),
            ),
          );
          setApplied(event.text.trim().slice(0, 160));
          onChanged();
        } else if (event.kind === "unchanged") {
          ended = true;
          fail(
            event.text.trim().slice(0, 240) || t`The bot didn't change the page.`,
            ids.filter((id) => !lost.includes(id)),
          );
        } else if (event.kind === "failed") {
          ended = true;
          fail(event.message);
        }
      }
      // Only lost blocks were found: nothing was sent, and each comment says why.
      if (!ended && !lost.length) fail(t`The bot didn't answer. Try again.`);
    } catch {
      if (!controller.signal.aborted) fail(t`Couldn't send. Try again.`);
    } finally {
      if (turn.current === controller) turn.current = null;
      setSending([]);
    }
  }
  // The queue as stored, for a send that ends after the owner has queued or removed others.
  const readQueued = () => (pageId ? readQueuedComments(pageId) : []);

  const lostText = t`This part of the page is gone, so the comment can't find it.`;
  return {
    on,
    setOn: (next: boolean) => (next ? setOn(true) : exit()),
    comments,
    full: comments.length >= PAGE_COMMENTS_MAX,
    pick,
    rects,
    sending,
    /** The bot's own account of the last change it made, shown for a moment; "" when it gave none. */
    applied,
    /** That a comment's block is no longer on the page, else what happened to it on its last send. */
    problemOf: (id: string) => (rects[id] === null ? lostText : problems[id]),
    frame: {
      on,
      anchors,
      onPick: (next: Omit<CommentPick, "editing">) => setPick(next),
      onRects: setRects,
    },
    cancelPick: () => setPick(null),
    edit: (id: string) => {
      const comment = comments.find((item) => item.id === id);
      const rect = rects[id];
      if (!comment || !rect) return;
      const { version: _version, ...anchor } = comment.anchor;
      setPick({ anchor, label: comment.label, rect, editing: id });
    },
    remove: (id: string) => {
      store(comments.filter((comment) => comment.id !== id));
      setProblems((current) => without([id], current));
      setPick((current) => (current?.editing === id ? null : current));
    },
    add,
    /** Queue the note and send it alone. */
    applyNow: (note: string) => {
      const comment = add(note);
      if (comment) void run([comment]);
    },
    send: () => void run(comments),
  };
}

export type PageCommenting = ReturnType<typeof usePageCommenting>;
