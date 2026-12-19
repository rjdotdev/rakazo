import type {
  PageCommentDraft,
  PageEditEvent,
  PageFrameAnchor,
  PageRect,
  PageTrackedAnchor,
} from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** The tracked id of the block being written about, which is not in the queue yet. */
const PICK_ID = "pick";

/** A block or words the owner picked, waiting for a note. */
type CommentPick = {
  anchor: PageFrameAnchor;
  label: string;
  rect: PageRect;
};

/** Where one device keeps a page's queue. */
type CommentStore = {
  read: (pageId: string) => PageCommentDraft[];
  write: (pageId: string, comments: readonly PageCommentDraft[]) => void;
};

/**
 * The owner's comment mode for one open page, the same in every app: the queue (kept where the
 * device keeps it), the pick being written, where the frame draws each queued block, and the
 * send. Everything the bot does with the comments happens on the server. A comment whose turn
 * ends without a change stays queued; one the server cannot find in the page any more is dropped
 * with its marker. A send that never hears back goes again under the same nonce while the queue is
 * the same, so the server joins the turn it already started instead of starting another. `send` asks for any consent the send needs, then reports the server's events until its
 * turn ends.
 */
export function usePageComments({
  page,
  store,
  send,
  onChanged,
  onFailed,
}: {
  page: { id: string; version: number } | undefined;
  store: CommentStore;
  send: (
    comments: PageCommentDraft[],
    expectedVersion: number,
    clientNonce: string,
    signal: AbortSignal,
    emit: (event: PageEditEvent) => void,
  ) => Promise<void>;
  /** The page may have a new version: read it again. */
  onChanged: () => void;
  /** A send did not finish; the comments stay queued. */
  onFailed: () => void;
}) {
  const pageId = page?.id;
  const [on, setOn] = useState(false);
  // The queue of the page now open, read again whenever the open page is another or has just loaded.
  const [queue, setQueue] = useState({ pageId, comments: pageId ? store.read(pageId) : [] });
  if (queue.pageId !== pageId) setQueue({ pageId, comments: pageId ? store.read(pageId) : [] });
  const comments = queue.pageId === pageId ? queue.comments : [];
  const [pick, setPick] = useState<CommentPick | null>(null);
  const [rects, setRects] = useState<Record<string, PageRect | null>>({});
  const [accent, setAccent] = useState<[number, number, number]>();
  const [sending, setSending] = useState<readonly string[]>([]);
  const turn = useRef<AbortController | null>(null);
  // The nonce of a send that has not ended for good, and the queue it was for.
  const attempt = useRef<{ key: string; nonce: string } | null>(null);
  useEffect(() => () => turn.current?.abort(), []);

  // Every change is made on what the store holds now, so another tab's comments are not overwritten.
  const keep = useCallback(
    (change: (queued: PageCommentDraft[]) => PageCommentDraft[]) => {
      if (!pageId) return;
      const next = change(store.read(pageId));
      setQueue({ pageId, comments: next });
      store.write(pageId, next);
    },
    [pageId, store],
  );

  const exit = useCallback(() => {
    setOn(false);
    setPick(null);
  }, []);
  const tracked = useMemo(() => {
    const queued = comments.map(
      ({ id, anchor }, index): PageTrackedAnchor => ({
        ...withoutVersion(anchor),
        id,
        n: index + 1,
        state: sending.includes(id) ? "working" : "queued",
      }),
    );
    return pick
      ? [...queued, { ...pick.anchor, id: PICK_ID, n: 0, state: "pinned" as const }]
      : queued;
  }, [comments, sending, pick]);

  const full = comments.length >= PAGE_COMMENTS_MAX;
  /** Queues the note on the picked block; at the cap the pick stays, so the note is not lost. */
  const add = (note: string) => {
    const text = note.trim();
    if (!pick || !page || !text || full) return;
    const comment: PageCommentDraft = {
      id: newClientId(),
      anchor: { ...pick.anchor, version: page.version },
      label: pick.label,
      note: text,
    };
    keep((queued) => [...queued, comment]);
    setRects((current) => ({ ...current, [comment.id]: pick.rect }));
    setPick(null);
  };

  /** Sends everything queued as one message; the comments show as working until the turn ends. */
  async function sendAll() {
    if (!page || !comments.length || sending.length) return;
    const batch = comments;
    const ids = batch.map((comment) => comment.id);
    const key = `${page.version}:${ids.join()}`;
    if (attempt.current?.key !== key) attempt.current = { key, nonce: newClientId() };
    const { nonce } = attempt.current;
    const controller = new AbortController();
    turn.current = controller;
    setSending(ids);
    setPick(null);
    const drop = (gone: readonly string[]) =>
      keep((queued) => queued.filter((comment) => !gone.includes(comment.id)));
    const emit = (event: PageEditEvent) => {
      // A turn that ended for good is not joined again: the next send is a new request.
      const open =
        event.kind === "working" ||
        event.kind === "lost" ||
        (event.kind === "failed" && event.stillWorking);
      if (!open) attempt.current = null;
      if (event.kind === "failed") onFailed();
      if (event.kind === "lost") drop(event.ids);
      else if (event.kind === "stale") onChanged();
      else if (event.kind === "edited") {
        drop(ids);
        // The change is in: the page is for reading again.
        exit();
        onChanged();
      } else if (event.kind === "unchanged") drop(ids);
    };
    try {
      await send(batch, page.version, nonce, controller.signal, emit);
    } catch {
      // The comments stay queued and the same send can go again.
      onFailed();
    } finally {
      if (turn.current === controller) turn.current = null;
      setSending([]);
    }
  }

  return {
    on,
    setOn: (next: boolean) => (next ? setOn(true) : exit()),
    comments,
    full,
    pick,
    rects,
    /** The page's accent as the frame draws it, so the host's controls match. */
    accent,
    sending,
    frame: {
      on,
      anchors: tracked,
      onPick: (next: CommentPick) => setPick(next),
      onRects: (next: Record<string, PageRect | null>, color?: [number, number, number]) => {
        setRects(next);
        if (color) setAccent(color);
      },
    },
    cancelPick: () => setPick(null),
    add,
    send: sendAll,
  };
}

function withoutVersion<T extends { version: number }>({ version: _version, ...rest }: T) {
  return rest;
}

export type PageComments = ReturnType<typeof usePageComments>;
