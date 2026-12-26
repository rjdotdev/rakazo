import type { PageEditInput, PageMark, PageSpot } from "@rakazo/contracts";
import { MAX_REPLY_QUOTES } from "@rakazo/contracts";
import { isServerUnreachable } from "../primitives/user-error.js";
import type { PageCitation } from "./page-citations.js";
import { citationKey, isPageComment, pageCitationText, pagePickKey } from "./page-citations.js";
import type { PagePick, WaitingPageComment } from "./page-comments.js";
import {
  followPageComments,
  pageComment,
  pageEditInput,
  pageResumeMessage,
  pageScrollTop,
  withPageComment,
} from "./page-comments.js";
import { followPageSpot } from "./page-spots.js";

type PageName = { id: string; title: string };

/** The box open on a part of a page, for a new comment or the one it edits. */
export type PageNote = {
  page: PageName;
  pick: PagePick;
  text: string;
  /** The key of the comment it edits or moves. */
  edits?: string;
  /** The part is no longer on the page. */
  lost?: true;
  /** Why the note could not join the waiting comments. */
  refused?: { full: true } | { otherPage: string };
};

/** The message carrying what waits, until the server has answered it. */
type Send = {
  nonce: string;
  /** What was asked, wherever its blocks have moved to since. */
  asks: string;
  /** Its answer never came, so it may have arrived. */
  unanswered?: true;
};

type WaitingPageComments = {
  /** Everything that goes with the next message: comments, and passages quoted from pages. */
  citations: readonly PageCitation[];
  /** The page whose parts can be picked now. */
  picking: string | null;
  note: PageNote | null;
  /** The key of a comment that goes to the part picked next. */
  moving: string | null;
  send: Send | null;
  /** The places of the last accepted comments, until the version they bring is shown. */
  asked: PageEditInput | null;
  /** Counts what the person changed from the page. */
  edits: number;
};

export type WaitingPageCommentStore = ReturnType<typeof createWaitingPageComments>;

const EMPTY: WaitingPageComments = {
  citations: [],
  picking: null,
  note: null,
  moving: null,
  send: null,
  asked: null,
  edits: 0,
};

const sentAs = (citation: PageCitation) =>
  isPageComment(citation)
    ? JSON.stringify([
        citation.page.id,
        citation.text,
        citation.comment,
        citation.pick.spot.hash,
        citation.pick.spot.copy,
        citation.pick.path,
      ])
    : JSON.stringify([citationKey(citation), citation.comment]);

/**
 * The comments waiting to be sent about a page, the box that writes them and their send. Nothing
 * written is dropped without the person doing it, and a send whose answer was lost goes out again
 * as the same message.
 */
export function createWaitingPageComments(accepts: () => boolean = () => true) {
  let state = EMPTY;
  const listeners = new Set<() => void>();
  function set(next: Partial<WaitingPageComments>) {
    if (accepts()) replace({ ...state, ...next });
  }
  function replace(next: WaitingPageComments) {
    state = next;
    for (const listener of listeners) listener();
  }
  const find = (key: string | null | undefined) =>
    state.citations.filter(isPageComment).find((item) => citationKey(item) === key);

  /** Puts what the box says among the waiting comments; false when it has to stay open. */
  function save(): boolean {
    const { note, citations } = state;
    if (!note?.text.trim()) {
      if (note) set({ note: null });
      return true;
    }
    const { page, pick, text, lost } = note;
    const comment = { ...pageComment(page, pick, text), ...(lost ? { lost } : {}) };
    const result = withPageComment(citations, comment, find(note.edits));
    if (!("citations" in result)) {
      set({ note: { ...note, refused: result } });
      return false;
    }
    set({ citations: result.citations, note: null, edits: state.edits + 1 });
    return true;
  }
  function edit(comment: WaitingPageComment) {
    const key = citationKey(comment);
    if (state.note?.edits === key || !save()) return;
    set({
      moving: null,
      note: {
        page: comment.page,
        pick: comment.pick,
        text: comment.comment ?? "",
        edits: key,
        ...(comment.lost ? { lost: true } : {}),
      },
    });
  }

  const store = {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setCitations: (citations: readonly PageCitation[]) => set({ citations }),
    /** Adds a passage quoted from a page, once; false when there are as many as a reply can hold. */
    quote(citation: PageCitation): boolean {
      const { citations } = state;
      const key = citationKey(citation);
      if (citations.some((item) => citationKey(item) === key)) return true;
      if (citations.filter((item) => !isPageComment(item)).length >= MAX_REPLY_QUOTES) return false;
      set({ citations: [...citations, citation], edits: state.edits + 1 });
      return true;
    },
    clear: () => replace(EMPTY),
    /** Something here would be lost by a reload. */
    holds: () => state.citations.length > 0 || Boolean(state.note?.text.trim()),
    togglePicking(pageId: string) {
      set({ picking: state.picking === pageId ? null : pageId, moving: null });
    },
    /** The person pointed at a part of the page, for a new comment or one that needs a place. */
    pick(page: PageName, pick: PagePick) {
      const { note } = state;
      const key = citationKey(pageComment(page, pick, ""));
      const known = find(key);
      const here = note?.page.id === page.id ? note : null;
      if (here && !here.lost && pagePickKey(here.pick) === pagePickKey(pick)) return;
      if (known) edit(known);
      else if (here?.lost) set({ note: { page, pick, text: here.text, edits: here.edits } });
      else {
        const moved = find(state.moving);
        const moves = moved?.page.id === page.id ? moved : undefined;
        if (!save()) return;
        set({
          note: {
            page,
            pick,
            text: moves?.comment ?? "",
            ...(moves ? { edits: citationKey(moves) } : {}),
          },
          moving: null,
        });
      }
    },
    write(text: string) {
      if (state.note) set({ note: { ...state.note, text, refused: undefined } });
    },
    save,
    edit,
    cancel: () => set({ note: null }),
    remove(comment: PageCitation) {
      const key = citationKey(comment);
      set({
        citations: state.citations.filter((item) => citationKey(item) !== key),
        note: state.note?.edits === key ? null : state.note,
        moving: state.moving === key ? null : state.moving,
        edits: state.edits + 1,
      });
    },
    /** Changes a comment's words outside the box on the page. */
    reword(comment: WaitingPageComment, text: string) {
      const key = citationKey(comment);
      set({
        citations: state.citations.map((item) =>
          citationKey(item) === key ? { ...item, comment: text } : item,
        ),
        edits: state.edits + 1,
      });
    },
    /** A comment emptied while rewording it is one taken back. */
    dropEmpty() {
      for (const item of state.citations.filter(isPageComment))
        if (!item.comment?.trim()) store.remove(item);
    },
    /** Sends the person back to the page, to point a comment whose part is gone at another. */
    pickAgain(comment: PageCitation) {
      if (save()) set({ moving: citationKey(comment), picking: comment.page.id });
    },
    /** The page as it is now: what waits follows its blocks, and never moves to another one. */
    follow(page: { id: string; marks: readonly PageMark[] }) {
      const citations = followPageComments(state.citations, page);
      const { note } = state;
      let nextNote = note;
      if (note?.page.id === page.id) {
        const spot = followPageSpot(page.marks, note.pick.spot);
        if (!spot) nextNote = note.lost ? note : { ...note, lost: true };
        else if (note.lost || pagePickKey({ ...note.pick, spot }) !== pagePickKey(note.pick))
          nextNote = { ...note, pick: { ...note.pick, spot }, lost: undefined };
      }
      if (citations === state.citations && nextNote === note) return;
      const now = (key: string | null | undefined) => {
        const at = state.citations.findIndex((item) => citationKey(item) === key);
        return at < 0 ? undefined : citationKey(citations[at]!);
      };
      if (nextNote?.edits) nextNote = { ...nextNote, edits: now(nextNote.edits) };
      set({ citations, note: nextNote, moving: now(state.moving) ?? null });
    },
    /** Closing a page keeps what was being written on it. */
    closePage(pageId: string) {
      if (state.note?.page.id === pageId) save();
      if (state.picking === pageId) set({ picking: null });
    },
    /** The number of the message that already asked this and got no answer. */
    unansweredNonce(payload: string): string | null {
      const { send, citations } = state;
      return send?.unanswered && send.asks === asks(citations, payload) ? send.nonce : null;
    },
    /** The message with what was picked and quoted from pages. */
    textWith: (text: string, pageId?: string) =>
      [text, pageCitationText(state.citations, pageId)].filter(Boolean).join("\n\n"),
    /** Comments that cannot go out as they are; a repeat of a send that may have arrived can. */
    held(payload: string): boolean {
      const { send } = state;
      const comments = state.citations.filter(isPageComment);
      return (
        Boolean(send && !send.unanswered) ||
        comments.some((item) => !item.comment?.trim()) ||
        (comments.some((item) => item.lost) && store.unansweredNonce(payload) === null)
      );
    },
    /** The places the next message is about. */
    pageEdit: () => pageEditInput(state.citations),
    beginSend(nonce: string, payload = "") {
      set({ send: { nonce, asks: asks(state.citations, payload) } });
    },
    /** A send did not go through: one the server refused is over, any other may have arrived. */
    failed(nonce: string, error?: unknown) {
      if (state.send?.nonce !== nonce) return;
      set({ send: isRefusal(error) ? null : { ...state.send, unanswered: true } });
    },
    /** Takes out what was sent; what was written or changed meanwhile keeps waiting. */
    accepted(citations: readonly PageCitation[]) {
      const { note } = state;
      const sent = new Set(citations.map(sentAs));
      const asked = pageEditInput(citations);
      const writing = Boolean(note?.text.trim());
      const edited = note?.edits && find(note.edits);
      set({
        citations: state.citations.filter((item) => !sent.has(sentAs(item))),
        send: null,
        ...(asked ? { asked } : {}),
        // A note still being written stays, and so does the mode.
        ...(asked && (!writing || (edited && edited.comment === note?.text))
          ? { note: null, picking: null }
          : {}),
      });
    },
    /** The places the version now shown was asked to change. */
    takeAsked(pageId: string): readonly PageSpot[] {
      if (state.asked?.pageId !== pageId) return [];
      const { spots } = state.asked;
      set({ asked: null });
      return spots;
    },
  };
  return store;
}

function isRefusal(error: unknown): boolean {
  const status = (error as { status?: unknown } | null | undefined)?.status;
  return typeof status === "number" && status >= 400 && status < 500 && !isServerUnreachable(error);
}

const asks = (citations: readonly PageCitation[], payload: string) =>
  JSON.stringify([payload, citations.map(sentAs)]);

/** Follows the version of a page on screen, so the next one can take over where it was. */
export function createPageTakeOver() {
  let top: number | null = 0;
  let shown: { version: number; marks: readonly PageMark[] } | null = null;
  return {
    /** True when the message says where the page on screen is scrolled to. */
    scrolled(message: unknown): boolean {
      const next = pageScrollTop(message);
      if (next !== null) top = next;
      return next !== null;
    },
    /** The next document opens at a place of its own. */
    jump() {
      top = null;
    },
    opened(version: number, marks: readonly PageMark[]) {
      shown ??= { version, marks };
    },
    /** What the next document is told; `asked` gives the places a newer version was to change. */
    next(version: number, marks: readonly PageMark[], asked: () => readonly PageSpot[]) {
      const before = shown && shown.version !== version ? shown : null;
      shown = { version, marks };
      return pageResumeMessage(top, before?.marks ?? marks, marks, before ? asked() : []);
    },
  };
}
