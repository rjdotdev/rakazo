import type {
  PageCommentDraft,
  PageCommentOutcome,
  PageEditEvent,
  PageFrameAnchor,
  PageRect,
  PageTrackedAnchor,
} from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTimeout } from "./hooks";

const APPLIED_SHOWN_MS = 5_000;
/** The tracked id of the block being written about, which is not in the queue yet. */
const PICK_ID = "pick";

/** A block or words the owner picked, waiting for a note; `editing` names a queued comment. */
type CommentPick = {
  anchor: PageFrameAnchor;
  label: string;
  rect: PageRect;
  editing?: string;
};

/** Why a comment is still queued: the bot could not do it, or the page moved on first. */
type CommentProblem = { reason: string };

/** A comment the bot answered in words instead of changing the page, with its answer. */
export type CommentAnswer = { comment: PageCommentDraft; reply: string };

/** The reasons the hook gives, in the app's language. */
type CommentWords = {
  stale: string;
  couldNot: string;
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
  const [accent, setAccent] = useState<[number, number, number]>();
  const [problems, setProblems] = useState<Record<string, CommentProblem>>({});
  const [answers, setAnswers] = useState<CommentAnswer[]>([]);
  // Comments whose block the bot could not find in the page it was sent against.
  const [lost, setLost] = useState<readonly string[]>([]);
  const [sending, setSending] = useState<readonly string[]>([]);
  const [applied, setApplied] = useState<number | null>(null);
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
  const without = <T>(ids: readonly string[], from: Record<string, T>) =>
    Object.fromEntries(Object.entries(from).filter(([id]) => !ids.includes(id)));

  const exit = useCallback(() => {
    setOn(false);
    setPick(null);
  }, []);
  const editing = pick?.editing;
  const tracked = useMemo(() => {
    const queued = comments.flatMap(({ id, anchor, label }, index): PageTrackedAnchor[] =>
      anchor && id !== editing
        ? [
            {
              ...withoutVersion(anchor),
              id,
              n: index + 1,
              state: sending.includes(id) ? "working" : "queued",
              label,
            },
          ]
        : [],
    );
    if (!pick) return queued;
    const at = editing ? comments.findIndex((comment) => comment.id === editing) : -1;
    return [
      ...queued,
      { ...pick.anchor, id: editing ?? PICK_ID, n: at + 1, state: "pinned" as const },
    ];
  }, [comments, sending, pick, editing]);

  const add = (note: string): PageCommentDraft | null => {
    const text = note.trim();
    if (!pick || !page || !text) return null;
    if (pick.editing) {
      const id = pick.editing;
      const updated = comments.map((comment) =>
        comment.id === id ? { ...comment, note: text } : comment,
      );
      keep(updated);
      setProblems((current) => without([id], current));
      setPick(null);
      return updated.find((comment) => comment.id === id) ?? null;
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
    setPick(null);
    setProblems((current) => without(ids, current));
    setLost((current) => current.filter((id) => !ids.includes(id)));
    const fail = (reason: string, only: readonly string[] = ids) =>
      setProblems((current) => ({
        ...current,
        ...Object.fromEntries(only.map((id) => [id, { reason }])),
      }));
    let missing: string[] = [];
    let ended = false;
    /** What became of each comment the bot was sent, by what it reported or else by the turn. */
    const settle = (
      outcomes: readonly PageCommentOutcome[],
      fallback: "changed" | "answered",
      said: string,
    ) => {
      const reported = new Map(outcomes.map((outcome) => [outcome.id, outcome]));
      const sent = batch.filter((comment) => !missing.includes(comment.id));
      const result = sent.map((comment) => ({
        comment,
        outcome: reported.get(comment.id) ?? { outcome: fallback, text: said },
      }));
      const done = result.filter(({ outcome }) => outcome.outcome !== "could-not");
      const doneIds = done.map(({ comment }) => comment.id);
      keep(queued().filter((comment) => !doneIds.includes(comment.id)));
      setAnswers((current) => [
        ...current.filter(({ comment }) => !doneIds.includes(comment.id)),
        ...done.flatMap(({ comment, outcome }) =>
          outcome.outcome === "answered"
            ? [{ comment, reply: (outcome.text || said).trim().slice(0, 1000) }]
            : [],
        ),
      ]);
      fail(
        words.couldNot,
        result
          .filter(({ outcome }) => outcome.outcome === "could-not")
          .map(({ comment }) => comment.id),
      );
      return done.filter(({ outcome }) => outcome.outcome === "changed").length;
    };
    const emit = (event: PageEditEvent) => {
      if (event.kind === "lost") {
        missing = event.ids;
        setLost((current) => [...current, ...event.ids]);
      } else if (event.kind === "stale") {
        ended = true;
        fail(words.stale);
        onChanged();
      } else if (event.kind === "edited") {
        ended = true;
        const changed = settle(event.outcomes, "changed", event.text);
        setApplied(changed || ids.length - missing.length);
        // The change is in: the page is for reading again.
        exit();
        onChanged();
      } else if (event.kind === "unchanged") {
        ended = true;
        settle(event.outcomes, "answered", event.text);
      } else if (event.kind === "failed") {
        ended = true;
        fail(
          words.couldNot,
          ids.filter((id) => !missing.includes(id)),
        );
      }
    };
    try {
      await send(batch, page.version, controller.signal, emit);
      // Only lost blocks were found: nothing was sent, and each comment says why.
      if (!ended && !missing.length) fail(words.couldNot);
    } catch {
      if (!controller.signal.aborted) fail(words.sendFailed);
    } finally {
      if (turn.current === controller) turn.current = null;
      setSending([]);
    }
  }

  const edit = (id: string) => {
    const comment = comments.find((item) => item.id === id);
    const rect = rects[id];
    if (!comment?.anchor || !rect) return;
    setPick({ anchor: withoutVersion(comment.anchor), label: comment.label, rect, editing: id });
  };

  const retry = (id: string) => {
    const comment = comments.find((item) => item.id === id);
    if (comment) void run([comment]);
  };

  return {
    on,
    setOn: (next: boolean) => (next ? setOn(true) : exit()),
    comments,
    full: comments.length >= PAGE_COMMENTS_MAX,
    pick,
    rects,
    /** The page's accent as the frame draws it, so the host's controls match. */
    accent,
    sending,
    /** How many spots the last send changed, shown for a moment. */
    applied,
    answers,
    /** Why a comment is still queued, if it is. */
    problemOf: (id: string): CommentProblem | undefined => problems[id],
    /** Whether a comment's block is gone from the page, so it can only be sent for the page. */
    removed: (comment: PageCommentDraft) =>
      comment.anchor !== null && (lost.includes(comment.id) || rects[comment.id] === null),
    frame: {
      on,
      anchors: tracked,
      onPick: (next: Omit<CommentPick, "editing">) => setPick(next),
      onRects: (next: Record<string, PageRect | null>, color?: [number, number, number]) => {
        setRects(next);
        if (color) setAccent(color);
      },
      onBadge: (id: string) => edit(id),
    },
    cancelPick: () => setPick(null),
    edit,
    remove: (id: string) => {
      keep(comments.filter((comment) => comment.id !== id));
      setProblems((current) => without([id], current));
      setPick((current) => (current?.editing === id ? null : current));
    },
    add,
    /** Queues the note and sends it with everything already queued. */
    addAndSend: (note: string) => {
      const comment = add(note);
      if (comment) void run([...comments.filter((item) => item.id !== comment.id), comment]);
    },
    retry,
    /** A comment whose spot is gone, sent as a note about the whole page. */
    sendForPage: (id: string) => {
      const comment = comments.find((item) => item.id === id);
      if (!comment) return;
      const whole: PageCommentDraft = { ...comment, anchor: null, label: "" };
      keep(comments.map((item) => (item.id === id ? whole : item)));
      void run([whole]);
    },
    /** The bot answered and left the page as it was; ask it again to make the change. */
    makeChange: ({ comment }: CommentAnswer) => {
      setAnswers((current) => current.filter((item) => item.comment.id !== comment.id));
      const again: PageCommentDraft = { ...comment, again: true };
      keep([...queued().filter((item) => item.id !== comment.id), again]);
      void run([again]);
    },
    dismiss: ({ comment }: CommentAnswer) =>
      setAnswers((current) => current.filter((item) => item.comment.id !== comment.id)),
    /**
     * Sends everything queued. Words typed in the composer go along as one more note about the
     * whole page.
     */
    send: (extra?: string) => {
      const text = extra?.trim();
      if (!text) return void run(comments);
      const note: PageCommentDraft = { id: newClientId(), anchor: null, label: "", note: text };
      keep([...comments, note]);
      void run([...comments, note]);
    },
  };
}

function withoutVersion<T extends { version: number }>({ version: _version, ...rest }: T) {
  return rest;
}

export type PageComments = ReturnType<typeof usePageComments>;
