import { useLingui } from "@lingui/react/macro";
import type { PageDetail } from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX } from "@rakazo/contracts";
import type { PageCitation, PageMark, PagePick, PageRect, WaitingPageComment } from "@rakazo/core";
import {
  changedPageMarks,
  citationKey,
  findPageSpot,
  followPageComments,
  isPageComment,
  pageComment,
  pageCommentPick,
  pageCommentPlaces,
  pageCommentsMessage,
  pageMarks,
  pagePickKey,
  pageScrollTop,
  withPageComment,
} from "@rakazo/core";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { setOpenPageNote } from "../../lib/composer/composer-draft";
import type { PageCommentingFrame } from "../../lib/pages/page-comments";
import type { PageSession } from "../../lib/pages/pages";
import { useEventListener } from "../../lib/use-event-listener";
import { isApplePlatform, primaryModifier } from "../../pages/shell/shell-shortcuts";
import { PageCommentLayer } from "./PageCommentLayer";
import { PageCommentToggle } from "./PageCommentToggle";

/** The box open on a part of the page, for a new comment or the one it edits. */
export type PageCommentBox = {
  pick: PagePick;
  /** Where the part was when it was picked, until the page reports where it is. */
  rect: PageRect;
  note: string;
  edited?: PageCitation;
  /** The part changed while the note was being written. */
  lost?: boolean;
};

const NO_COMMENTS: readonly PageCitation[] = [];
const NO_PLACES: ReadonlyMap<string, PageRect | null> = new Map();
const noQueue = () => () => {};

type ShownPage = Pick<PageDetail, "id" | "title" | "code" | "version" | "botId" | "groupId">;

/**
 * The owner's comments on parts of the open page. They wait in the chat's composer and go out with
 * its next message; this draws them on the page, and the box that writes them.
 */
export function usePageCommenting(page: ShownPage | undefined, session: PageSession) {
  const { t } = useLingui();
  const { comments: shared } = session;
  const marks = useMemo(() => (page ? pageMarks(page.code) : []), [page?.code]);
  const queue = useSyncExternalStore(shared.subscribe, shared.get);
  const waiting = useSyncExternalStore(
    queue?.subscribe ?? noQueue,
    () => queue?.read() ?? NO_COMMENTS,
  );
  const mine = useMemo(
    () =>
      waiting.filter(
        (item): item is WaitingPageComment => isPageComment(item) && item.page.id === page?.id,
      ),
    [waiting, page?.id],
  );
  const [on, setOn] = useState(false);
  const [box, setBox] = useState<PageCommentBox | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** A comment whose part is gone, waiting for another part to be picked. */
  const [moving, setMoving] = useState<PageCitation | null>(null);
  const [places, setPlaces] = useState(NO_PLACES);
  // Only the page's own chat can take its comments.
  const available =
    marks.length > 0 &&
    queue !== null &&
    (page?.groupId ? queue.chat.groupId === page.groupId : queue.chat.botId === page?.botId) &&
    Boolean(page?.groupId || page?.botId);
  const commenting = available && on;

  // The blocks the last message was about, for the outline on the version it brings.
  const commented = useRef<readonly PagePick["spot"][]>([]);
  const scrollTop = useRef(0);
  const shown = useRef<{ version: number; marks: readonly PageMark[] } | null>(null);
  const onTakeOver = useCallback(() => {
    const before = shown.current;
    let changed: PageMark[] = [];
    if (page && before && before.version !== page.version) {
      const spots = commented.current.flatMap((spot) => findPageSpot(before.marks, spot) ?? []);
      changed = changedPageMarks(before.marks, marks, spots);
      commented.current = [];
    }
    if (page) shown.current = { version: page.version, marks };
    return {
      type: "rakazo-page:resume",
      top: scrollTop.current,
      changed: changed.map(({ start, end, hash }) => ({ start, end, hash })),
    };
  }, [page?.version, marks]);
  useEffect(() => {
    if (page && !shown.current) shown.current = { version: page.version, marks };
  }, [page?.version, marks]);

  // A new version moves some blocks and drops others; a comment never jumps to another one.
  const follow = useEffectEvent(() => {
    if (!page || !marks.length || !queue) return;
    const list = [...queue.read()];
    const next = followPageComments(list, { id: page.id, marks });
    if (next !== list) queue.write(next, false);
    if (!box) return;
    const found = findPageSpot(marks, box.pick.spot);
    if (!found) {
      setBox({ ...box, lost: true });
      setProblem(t`This part changed. Pick it again.`);
    } else if (found.start !== box.pick.spot.start || found.end !== box.pick.spot.end)
      setBox({
        ...box,
        pick: { ...box.pick, spot: { ...box.pick.spot, start: found.start, end: found.end } },
      });
  });
  useEffect(() => follow(), [marks, queue]);

  function closeBox() {
    setBox(null);
    setProblem(null);
  }
  /** Puts what the box says among the waiting comments; false when it has to stay open. */
  function save(from: PageCommentBox): boolean {
    if (!page || !queue || from.lost) return false;
    const result = withPageComment(
      queue.read(),
      pageComment(page, from.pick, from.note),
      from.edited,
    );
    if ("citations" in result) {
      queue.write(result.citations, true);
      closeBox();
      return true;
    }
    setProblem(
      "full" in result
        ? t`A message can carry up to ${PAGE_COMMENTS_MAX} comments.`
        : t`Send or remove your comments on ${result.otherPage} first.`,
    );
    return false;
  }
  function edit(comment: WaitingPageComment) {
    if (box?.note.trim() && box.edited !== comment && !save(box)) return;
    setProblem(null);
    setBox({
      pick: comment.pick,
      rect: places.get(pagePickKey(comment.pick)) ?? { x: 0, y: 0, width: 0, height: 0 },
      note: comment.comment ?? "",
      edited: comment,
    });
  }
  function pick(next: PagePick, rect: PageRect) {
    const known = mine.find((item) => pagePickKey(item.pick) === pagePickKey(next));
    if (known && known !== moving && !box?.lost) {
      if (known !== box?.edited) edit(known);
      return;
    }
    // A note whose part is gone, or a comment picked again, moves to the new part.
    if (box?.lost) {
      setBox({ ...box, pick: next, rect, lost: false });
      setProblem(null);
      return;
    }
    if (box && pagePickKey(box.pick) === pagePickKey(next)) return;
    if (box?.note.trim() && !save(box)) return;
    setProblem(null);
    setBox({
      pick: next,
      rect,
      note: moving?.comment ?? "",
      ...(moving ? { edited: moving } : {}),
    });
    setMoving(null);
  }
  function toggle() {
    setMoving(null);
    setOn(!on);
  }

  const onSent = useEffectEvent((spots: readonly PagePick["spot"][]) => {
    commented.current = spots;
    // A note still being written stays, and so does the mode.
    if (!box?.note.trim()) {
      closeBox();
      setOn(false);
    }
  });
  const onPickAgain = useEffectEvent((comment: PageCitation) => {
    if (box?.note.trim() && !save(box)) return;
    closeBox();
    setMoving(comment);
    setOn(true);
  });
  useEffect(() => {
    const stops = [
      shared.onSent((edit) => onSent(edit.spots)),
      shared.onPickAgain((comment) => onPickAgain(comment)),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [shared]);
  // Closing the page keeps a note as closing a citation's box does.
  const keepNote = useEffectEvent(() => {
    if (box?.note.trim()) save(box);
  });
  useEffect(() => () => keepNote(), []);
  const writing = Boolean(box?.note.trim());
  useEffect(() => {
    setOpenPageNote(writing);
    return () => setOpenPageNote(false);
  }, [writing]);
  useEventListener(available ? window : null, "keydown", (event) => {
    if (event.repeat || event.altKey || !event.shiftKey || event.key.toLowerCase() !== "c") return;
    if (!primaryModifier(event, isApplePlatform())) return;
    event.preventDefault();
    toggle();
  });

  const message = useMemo(() => {
    const picks = mine.filter((item) => !item.lost).map((item) => item.pick);
    if (box && !box.lost && !picks.some((item) => pagePickKey(item) === pagePickKey(box.pick)))
      picks.push(box.pick);
    return pageCommentsMessage(commenting, commenting ? picks : []);
  }, [commenting, mine, box?.pick, box?.lost]);
  const receive = useEffectEvent((data: unknown) => {
    const top = pageScrollTop(data);
    if (top !== null) {
      scrollTop.current = top;
      return true;
    }
    const next = pageCommentPlaces(data);
    if (next) setPlaces(next);
    return next !== null;
  });
  const act = useEffectEvent((data: unknown) => {
    if (!available) return false;
    if ((data as { type?: unknown } | null)?.type === "rakazo-page:comment-key") {
      toggle();
      return true;
    }
    const picked = commenting ? pageCommentPick(data, marks) : null;
    if (picked) pick(picked.pick, picked.rect);
    return picked !== null;
  });
  const frame = useMemo<PageCommentingFrame>(
    () => ({ message, receive: (data) => receive(data), act: (data) => act(data) }),
    [message],
  );

  const face = queue?.chat.faces.find(({ id }) => id === page?.botId) ?? queue?.chat.faces[0];
  return {
    /** The page's blocks can be found, so its versions can be followed and outlined. */
    marked: marks.length > 0,
    frame: marks.length > 0 ? frame : undefined,
    onTakeOver: marks.length > 0 || shown.current?.marks.length ? onTakeOver : undefined,
    /** Closes the box, then the mode; false when neither was open. */
    onEscape(): boolean {
      if (box && commenting) closeBox();
      else if (commenting) toggle();
      else return false;
      return true;
    },
    toggle: available ? (
      <PageCommentToggle
        on={on}
        hint={!box && (moving !== null || mine.length === 0)}
        onToggle={toggle}
      />
    ) : null,
    layer: commenting ? (
      <PageCommentLayer
        comments={mine}
        places={places}
        box={box}
        face={face}
        problem={problem}
        onEdit={edit}
        onNote={(note) => setBox((current) => current && { ...current, note })}
        onSave={() => {
          if (box) save(box);
        }}
        onRemove={() => {
          const key = box?.edited && citationKey(box.edited);
          queue?.write(
            queue.read().filter((item) => citationKey(item) !== key),
            true,
          );
          closeBox();
        }}
        onCancel={closeBox}
      />
    ) : null,
  };
}
