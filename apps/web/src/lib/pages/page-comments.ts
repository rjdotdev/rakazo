import type { BotAvatarSet, PageEditInput, Run, ThreadMessage } from "@rakazo/contracts";
import type { PageCitation } from "@rakazo/core";

export type PageCommentFace = { id: string; color: string; avatarSet?: BotAvatarSet };

/** The chat a page's comments go to: the one whose composer is on screen. */
export type PageCommentChat = {
  botId?: string;
  groupId?: string;
  faces: readonly PageCommentFace[];
};

/** That composer's waiting comments, which it keeps with its other citations. */
export type PageCommentQueue = {
  chat: PageCommentChat;
  read: () => readonly PageCitation[];
  subscribe: (listener: () => void) => () => void;
  /** `edited` when the person changed something, not when a comment followed its block. */
  write: (next: PageCitation[], edited: boolean) => void;
};

/** What that chat says and which turns it runs, to follow the comments that were sent. */
export type PageCommentActivity = { messages: readonly ThreadMessage[]; runs: readonly Run[] };
const NO_ACTIVITY: PageCommentActivity = { messages: [], runs: [] };

/** What the open page's frame is told about comments, and what it reports back. */
export type PageCommentingFrame = {
  message: object;
  /** Takes where the page is scrolled to and where its commented parts stand. */
  receive: (data: unknown) => boolean;
  /** Takes what the person did in the page: picked a part, or pressed the shortcut. */
  act: (data: unknown) => boolean;
};

function createListeners<T = void>() {
  const listeners = new Set<(value: T) => void>();
  return {
    emit(value: T) {
      for (const listener of listeners) listener(value);
    },
    subscribe(listener: (value: T) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** How the open page and the chat's composer share the comments waiting between them. */
export function createPageComments() {
  let queue: PageCommentQueue | null = null;
  const attached = createListeners();
  const sent = createListeners<PageEditInput>();
  const picksAgain = createListeners<PageCitation>();
  const edited = createListeners<string>();
  const active = createListeners();
  let activity = NO_ACTIVITY;
  let waitingPick: PageCitation | null = null;
  return {
    attach(next: PageCommentQueue) {
      queue = next;
      attached.emit();
      return () => {
        if (queue !== next) return;
        queue = null;
        attached.emit();
      };
    },
    get: () => queue,
    subscribe: attached.subscribe,
    /** The message with these comments was accepted. */
    sent: sent.emit,
    onSent: sent.subscribe,
    /** The waiting comments of the chat with this draft key were changed by the person. */
    edited: edited.emit,
    onEdited: edited.subscribe,
    /** Points a comment whose block is gone at another one, once its page is open. */
    pickAgain(comment: PageCitation) {
      waitingPick = comment;
      picksAgain.emit(comment);
    },
    onPickAgain(listener: (comment: PageCitation) => void) {
      const take = (comment: PageCitation) => {
        waitingPick = null;
        listener(comment);
      };
      if (waitingPick) take(waitingPick);
      return picksAgain.subscribe(take);
    },
    activity: {
      set(next: PageCommentActivity) {
        activity = next;
        active.emit();
      },
      get: () => activity,
      subscribe: active.subscribe,
    },
  };
}
