import type {
  PageCommentDraft,
  PageEditEvent,
  PageFramePick,
  PageRect,
  PageTrackedAnchor,
} from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const PICK_ID = "pick";

type CommentStore = {
  read: (pageId: string) => PageCommentDraft[];
  write: (pageId: string, comments: readonly PageCommentDraft[]) => void;
};

export function usePageComments({
  page,
  store,
  send,
  onChanged,
}: {
  page: { id: string; version: number } | undefined;
  store: CommentStore;
  send: (
    comments: PageCommentDraft[],
    expectedVersion: number,
    signal: AbortSignal,
    emit: (event: PageEditEvent) => void,
  ) => Promise<void>;
  onChanged: () => void;
}) {
  const pageId = page?.id;
  const [on, setOn] = useState(false);
  const readQueue = () => ({ pageId, comments: pageId ? store.read(pageId) : [] });
  const [queue, setQueue] = useState(readQueue);
  if (queue.pageId !== pageId) setQueue(readQueue);
  const comments = queue.pageId === pageId ? queue.comments : [];
  const latest = useRef(comments);
  latest.current = comments;
  const [pick, setPick] = useState<PageFramePick | null>(null);
  const [rects, setRects] = useState<Record<string, PageRect | null>>({});
  const [accent, setAccent] = useState<[number, number, number]>();
  const [sending, setSending] = useState<readonly string[]>([]);
  const turn = useRef<AbortController | null>(null);
  useEffect(() => () => turn.current?.abort(), []);

  const keep = useCallback(
    (next: PageCommentDraft[]) => {
      latest.current = next;
      setQueue({ pageId, comments: next });
      if (pageId) store.write(pageId, next);
    },
    [pageId, store],
  );

  const exit = useCallback(() => {
    setOn(false);
    setPick(null);
  }, []);
  const tracked = useMemo(() => {
    const queued = comments.map(
      ({ id, anchor: { version: _, ...anchor }, label }, index): PageTrackedAnchor => ({
        ...anchor,
        id,
        n: index + 1,
        state: sending.includes(id) ? "working" : "queued",
        label,
      }),
    );
    return pick
      ? [...queued, { ...pick.anchor, id: PICK_ID, n: 0, state: "pinned" as const }]
      : queued;
  }, [comments, sending, pick]);

  const full = comments.length >= PAGE_COMMENTS_MAX;
  const add = (note: string) => {
    const text = note.trim();
    if (!pick || !page || !text || full) return;
    const comment: PageCommentDraft = {
      id: newClientId(),
      anchor: { ...pick.anchor, version: page.version },
      label: pick.label,
      note: text,
    };
    keep([...comments, comment]);
    setRects((current) => ({ ...current, [comment.id]: pick.rect }));
    setPick(null);
  };

  async function sendAll() {
    if (!page || !comments.length || sending.length) return;
    const batch = comments;
    const ids = batch.map((comment) => comment.id);
    const controller = new AbortController();
    turn.current = controller;
    setSending(ids);
    setPick(null);
    const drop = (gone: readonly string[]) =>
      keep(latest.current.filter((comment) => !gone.includes(comment.id)));
    const emit = (event: PageEditEvent) => {
      if (event.kind === "lost") drop(event.ids);
      else if (event.kind === "stale") onChanged();
      else if (event.kind === "edited") {
        drop(ids);
        exit();
        onChanged();
      } else if (event.kind === "unchanged") drop(ids);
    };
    try {
      await send(batch, page.version, controller.signal, emit);
    } catch {
      return;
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
    accent,
    sending,
    frame: {
      on,
      anchors: tracked,
      onPick: setPick,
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

export type PageComments = ReturnType<typeof usePageComments>;
