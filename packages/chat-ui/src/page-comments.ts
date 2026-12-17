import type { PageCommentDraft, PageEditEvent, PageFrameAnchor, PageRect } from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTimeout } from "./hooks";

const APPLIED_SHOWN_MS = 6_000;

/** A block or words the owner picked, waiting for a note; `editing` names a queued comment. */
type CommentPick = {
  anchor: PageFrameAnchor;
  label: string;
  rect: PageRect;
  editing?: string;
};

/** Why a comment is still queued, and what the bot said when it answered without changing it. */
export type CommentProblem = { reason: string; reply?: string };

/** The reasons the hook gives, in the app's language. */
type CommentWords = {
  /** The bot did not find the comment's block in the page it was sent against. */
  lost: string;
  /** The block left the page while the owner was looking. */
  gone: string;
  stale: string;
  /** The bot answered and left the spot as it was. */
  unchanged: string;
  failed: string;
  noAnswer: string;
  sendFailed: string;
};

/** Where one device keeps a page's queue. */
type CommentStore = {
  read: (pageId: string) => PageCommentDraft[];
  write: (pageId: string, comments: readonly PageCommentDraft[]) => void;
};

/**
 * The owner's comment mode for one open page, the same in every app: the queue (kept where the
 * device keeps it), the pick being written, where the frame draws each queued block, and the
 * send. Everything the bot does with the comments happens on the server; this only shows what
 * became of each one. `send` asks for any consent the send needs, then reports the server's
 * events until its turn ends.
 */
export function usePageComments({
  page,
  store,
  words,
  send,
  onChanged,
}: {
  page: { id: string; version: number } | undefined;
  store: CommentStore;
  words: CommentWords;
  send: (
    comments: PageCommentDraft[],
    expectedVersion: number,
    signal: AbortSignal,
    emit: (event: PageEditEvent) => void,
  ) => Promise<void>;
  /** The page may have a new version: read it again. */
  onChanged: () => void;
}) {
  const pageId = page?.id;
  const [on, setOn] = useState(false);
  const [comments, setComments] = useState<PageCommentDraft[]>(() =>
    pageId ? store.read(pageId) : [],
  );
  const [pick, setPick] = useState<CommentPick | null>(null);
  const [rects, setRects] = useState<Record<string, PageRect | null>>({});
  const [problems, setProblems] = useState<Record<string, CommentProblem>>({});
  const [sending, setSending] = useState<readonly string[]>([]);
  const [applied, setApplied] = useState<string | null>(null);
  useTimeout(() => setApplied(null), applied === null ? null : APPLIED_SHOWN_MS, applied);
  const turn = useRef<AbortController | null>(null);
  useEffect(() => () => turn.current?.abort(), []);

  const keep = useCallback(
    (next: PageCommentDraft[]) => {
      setComments(next);
      if (pageId) store.write(pageId, next);
    },
    [pageId, store],
  );
  const without = (ids: readonly string[], from: Record<string, CommentProblem>) =>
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
      keep(comments.map((comment) => (comment.id === id ? { ...comment, note: text } : comment)));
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
    keep([...comments, comment]);
    setRects((current) => ({ ...current, [comment.id]: pick.rect }));
    setPick(null);
    return comment;
  };

  // The queue as stored, for a send that ends after the owner has queued or removed others.
  const queued = () => (pageId ? store.read(pageId) : []);

  async function run(batch: PageCommentDraft[]) {
    if (!page || !batch.length || sending.length) return;
    const ids = batch.map((comment) => comment.id);
    const controller = new AbortController();
    turn.current = controller;
    setSending(ids);
    setApplied(null);
    setProblems((current) => without(ids, current));
    const fail = (problem: CommentProblem, only: readonly string[] = ids) =>
      setProblems((current) => ({
        ...current,
        ...Object.fromEntries(only.map((id) => [id, problem])),
      }));
    let lost: string[] = [];
    let ended = false;
    const emit = (event: PageEditEvent) => {
      if (event.kind === "lost") {
        lost = event.ids;
        fail({ reason: words.lost }, lost);
      } else if (event.kind === "stale") {
        ended = true;
        fail({ reason: words.stale });
        onChanged();
      } else if (event.kind === "edited") {
        ended = true;
        keep(queued().filter((comment) => !ids.includes(comment.id) || lost.includes(comment.id)));
        setApplied(event.text.trim().slice(0, 160));
        onChanged();
      } else if (event.kind === "unchanged") {
        ended = true;
        fail(
          { reason: words.unchanged, reply: event.text.trim().slice(0, 1000) || undefined },
          ids.filter((id) => !lost.includes(id)),
        );
      } else if (event.kind === "failed") {
        ended = true;
        fail({ reason: words.failed, reply: event.message || undefined });
      }
    };
    try {
      await send(batch, page.version, controller.signal, emit);
      // Only lost blocks were found: nothing was sent, and each comment says why.
      if (!ended && !lost.length) fail({ reason: words.noAnswer });
    } catch {
      if (!controller.signal.aborted) fail({ reason: words.sendFailed });
    } finally {
      if (turn.current === controller) turn.current = null;
      setSending([]);
    }
  }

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
    problemOf: (id: string): CommentProblem | undefined =>
      rects[id] === null ? { reason: words.gone } : problems[id],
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
      keep(comments.filter((comment) => comment.id !== id));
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

export type PageComments = ReturnType<typeof usePageComments>;
