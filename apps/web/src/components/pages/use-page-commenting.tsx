import type { PageDetail, PageMark } from "@rakazo/contracts";
import type { PageRect, WaitingPageComment } from "@rakazo/core";
import {
  createPageTakeOver,
  createWaitingPageComments,
  isPageComment,
  pageCommentPick,
  pageCommentPlaces,
  pageCommentsMessage,
  waitingPagePicks,
} from "@rakazo/core";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { PageCommentingFrame } from "../../lib/pages/page-comments";
import type { PageSession } from "../../lib/pages/pages";
import { useEventListener } from "../../lib/use-event-listener";
import { isApplePlatform, primaryModifier } from "../../pages/shell/shell-shortcuts";
import { PageCommentLayer } from "./PageCommentLayer";
import { PageCommentToggle } from "./PageCommentToggle";
import "./start-page-comments";

const NO_MARKS: readonly PageMark[] = [];
const NO_PLACES: ReadonlyMap<string, PageRect | null> = new Map();
const NOWHERE: PageRect = { x: 0, y: 0, width: 0, height: 0 };
/** Stands in while no chat's composer is on screen. */
const NO_QUEUE = createWaitingPageComments(() => false);

type ShownPage = Pick<PageDetail, "id" | "title" | "marks" | "version" | "botId" | "groupId">;

/**
 * The owner's comments on parts of the open page. They wait in the chat's composer and go out with
 * its next message; this draws them on the page, and the box that writes them.
 */
export function usePageCommenting(page: ShownPage | undefined, session: PageSession, open = true) {
  const { comments: shared } = session;
  const marks = page?.marks ?? NO_MARKS;
  const queue = useSyncExternalStore(shared.subscribe, shared.get);
  const store = queue?.waiting ?? NO_QUEUE;
  const waiting = useSyncExternalStore(store.subscribe, store.get);
  const mine = useMemo(
    () =>
      waiting.citations.filter(
        (item): item is WaitingPageComment => isPageComment(item) && item.page.id === page?.id,
      ),
    [waiting.citations, page?.id],
  );
  const note = page && waiting.note?.page.id === page.id ? waiting.note : null;
  const [places, setPlaces] = useState(NO_PLACES);
  /** Where the noted part was when it was picked, until the page reports where it is. */
  const [pickedAt, setPickedAt] = useState(NOWHERE);
  // Only the page's own chat can take its comments.
  const available =
    open &&
    marks.length > 0 &&
    queue !== null &&
    (page?.groupId ? queue.chat.groupId === page.groupId : queue.chat.botId === page?.botId) &&
    Boolean(page?.groupId || page?.botId);
  /** The page on screen has said that its parts can be picked. */
  const [heard, setHeard] = useState(false);
  const commenting = available && heard && waiting.picking === page?.id;

  const takeOver = useMemo(createPageTakeOver, [page?.id]);
  const onTakeOver = useCallback(
    () => (page ? takeOver.next(page.version, marks, () => store.takeAsked(page.id)) : {}),
    [takeOver, store, page?.id, page?.version, marks],
  );
  useEffect(() => {
    if (page) takeOver.opened(page.version, marks);
  }, [takeOver, page?.version, marks]);
  useEffect(() => {
    if (page && marks.length) store.follow({ id: page.id, marks });
  }, [store, page?.id, marks]);
  const openId = open ? page?.id : undefined;
  useEffect(() => (openId ? () => store.closePage(openId) : undefined), [store, openId]);

  const toggle = () => page && store.togglePicking(page.id);
  useEventListener(available && heard ? window : null, "keydown", (event) => {
    if (event.repeat || event.altKey || !event.shiftKey || event.key.toLowerCase() !== "c") return;
    if (!primaryModifier(event, isApplePlatform())) return;
    event.preventDefault();
    toggle();
  });

  const message = useMemo(() => {
    return pageCommentsMessage(commenting, commenting ? waitingPagePicks(mine, note) : []);
  }, [commenting, mine, note?.pick, note?.lost]);
  const receive = useEffectEvent((data: unknown) => {
    if (takeOver.scrolled(data)) {
      setHeard(true);
      return true;
    }
    const next = pageCommentPlaces(data);
    if (next) setPlaces(next);
    return next !== null;
  });
  const act = useEffectEvent((data: unknown) => {
    if (!available || !page) return false;
    if ((data as { type?: unknown } | null)?.type === "rakazo-page:comment-key") {
      toggle();
      return true;
    }
    const picked = commenting ? pageCommentPick(data, marks) : null;
    if (!picked) return false;
    store.pick({ id: page.id, title: page.title }, picked.pick);
    setPickedAt(picked.rect);
    return true;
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
    onTakeOver: marks.length > 0 ? onTakeOver : undefined,
    /** The page is about to open again at a section of its own. */
    jump: takeOver.jump,
    /** Closes the box, then the mode; false when neither was open. */
    onEscape(): boolean {
      if (!commenting) return false;
      if (note) store.cancel();
      else toggle();
      return true;
    },
    toggle: available ? (
      <PageCommentToggle
        on={commenting}
        disabled={!heard}
        hint={!note && (waiting.moving !== null || mine.length === 0)}
        onToggle={toggle}
      />
    ) : null,
    layer: commenting ? (
      <PageCommentLayer
        comments={mine}
        places={places}
        note={note}
        pickedAt={pickedAt}
        face={face}
        store={store}
      />
    ) : null,
  };
}
