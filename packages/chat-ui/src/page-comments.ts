import type {
  PageCommentDraft,
  PageEditEvent,
  PageFramePick,
  PageTrackedAnchor,
} from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type CommentStore = {
  lock?: (id: string, change: () => void) => Promise<void> | void;
  subscribe?: (id: string, refresh: () => void) => () => void;
  read: (pageId: string) => PageCommentDraft[];
  write: (pageId: string, comments: readonly PageCommentDraft[]) => void;
};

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
  onChanged: () => void;
  onFailed: (pending?: boolean) => void;
}) {
  const pageId = page?.id;
  const [on, setOn] = useState(false);
  const [comments, setComments] = useState(() => (pageId ? store.read(pageId) : []));
  const [pick, setPick] = useState<PageFramePick | null>(null);
  const [sending, setSending] = useState<readonly string[]>([]);
  const turn = useRef<AbortController | null>(null);
  // The nonce of a send that has not ended for good, and the queue it was for.
  const attempt = useRef<{ key: string; nonce: string } | null>(null);
  useEffect(() => {
    const refresh = () => setComments(pageId ? store.read(pageId) : []);
    refresh();
    const unsubscribe = pageId ? store.subscribe?.(pageId, refresh) : undefined;
    return () => {
      unsubscribe?.();
      turn.current?.abort();
    };
  }, [store, pageId]);

  function update(change: (queued: PageCommentDraft[]) => PageCommentDraft[]) {
    if (!pageId) return;
    const apply = () => {
      const queued = store.read(pageId);
      const next = change(queued);
      if (next !== queued) store.write(pageId, next);
      setComments(next);
    };
    return store.lock ? store.lock(pageId, apply) : apply();
  }

  const exit = useCallback(() => {
    setOn(false);
    setPick(null);
  }, []);
  const anchorPicked = pick?.anchor;
  const tracked = useMemo(() => {
    const queued = comments.map(
      ({ id, anchor: { version: _version, ...anchor } }, index): PageTrackedAnchor => ({
        ...anchor,
        id,
        n: index + 1,
        state: sending.includes(id) ? "working" : "queued",
      }),
    );
    return anchorPicked
      ? [...queued, { ...anchorPicked, id: "pick", n: 0, state: "pinned" as const }]
      : queued;
  }, [comments, sending, anchorPicked]);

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
    return update((queued) => {
      if (queued.length >= PAGE_COMMENTS_MAX) return queued;
      setPick((current) => (current?.anchor === pick.anchor ? null : current));
      return [...queued, comment];
    });
  };

  async function sendAll() {
    if (!page || turn.current) return;
    const batch = store.read(page.id);
    if (!batch.length) return;
    const ids = batch.map((comment) => comment.id);
    const key = `${page.version}:${ids.join()}`;
    if (attempt.current?.key !== key) attempt.current = { key, nonce: newClientId() };
    const { nonce } = attempt.current;
    const controller = new AbortController();
    turn.current = controller;
    setSending(ids);
    setPick(null);
    const gone = new Set<string>();
    const emit = (event: PageEditEvent) => {
      if (event.kind === "working") return;
      if (event.kind === "lost") {
        for (const id of event.ids) gone.add(id);
        return;
      }
      if (event.kind !== "failed" || !event.stillWorking) attempt.current = null;
      if (event.kind === "failed") return onFailed(event.stillWorking);
      if (event.kind !== "stale") for (const id of ids) gone.add(id);
      if (event.kind === "edited") exit();
      if (event.kind !== "unchanged") onChanged();
    };
    try {
      await send(batch, page.version, nonce, controller.signal, emit);
    } catch {
      if (!controller.signal.aborted) onFailed();
    } finally {
      if (gone.size) await update((queued) => queued.filter((c) => !gone.has(c.id)));
      turn.current = null;
      setSending([]);
    }
  }

  return {
    on,
    setOn: (next: boolean) => (next ? setOn(true) : exit()),
    comments,
    full,
    pick,
    waiting: comments.filter((c) => !sending.includes(c.id)).length,
    sending,
    frame: {
      on,
      anchors: tracked,
      onPick: setPick,
      onRects: (rects: Record<string, PageFramePick["rect"] | null>) => {
        const rect = rects.pick;
        if (rect) setPick((current) => (current ? { ...current, rect } : null));
      },
    },
    cancelPick: () => setPick(null),
    add,
    send: sendAll,
  };
}

export type PageComments = ReturnType<typeof usePageComments>;
