import type { BotAvatarSet, Run, ThreadMessage } from "@rakazo/contracts";
import type { createWaitingPageComments, WaitingPageCommentStore } from "@rakazo/core";
import { useSyncExternalStore } from "react";
import type { PageCommentSend } from "../../pages/shell/composer/PageCommentSend";
import type { PageCommentPill } from "../../pages/shell/composer/page-comment-pill";

export type PageCommentFace = { id: string; color: string; avatarSet?: BotAvatarSet };

/** The chat a page's comments go to: the one whose composer is on screen. */
type PageCommentChat = {
  botId?: string;
  groupId?: string;
  faces: readonly PageCommentFace[];
};

/** That composer's chat, and what waits in it about pages. */
type PageCommentQueue = { chat: PageCommentChat; waiting: WaitingPageCommentStore };

/** What that chat says and which turns it runs, to follow the comments that were sent. */
type PageCommentActivity = { messages: readonly ThreadMessage[]; runs: readonly Run[] };
const NO_ACTIVITY: PageCommentActivity = { messages: [], runs: [] };

/** What the open page's frame is told about comments, and what it reports back. */
export type PageCommentingFrame = {
  message: object;
  /** Takes where the page is scrolled to and where its commented parts stand. */
  receive: (data: unknown) => boolean;
  /** Takes what the person did in the page: picked a part, or pressed the shortcut. */
  act: (data: unknown) => boolean;
};

function createListeners() {
  const listeners = new Set<() => void>();
  return {
    emit() {
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

type PageCommentCode = {
  createWaitingPageComments: typeof createWaitingPageComments;
  PageCommentPill: typeof PageCommentPill;
  PageCommentSend: typeof PageCommentSend;
};
let code: PageCommentCode | undefined;
const started = createListeners();

/** Only an open page can be commented on or quoted, so the code for both arrives with the first. */
export function startPageCommentCode(next: PageCommentCode) {
  code = next;
  started.emit();
}
export const pageCommentCode = () => code;
export const usePageCommentCode = () => useSyncExternalStore(started.subscribe, pageCommentCode);

/** How the open page and the chat's composer share the comments waiting between them. */
export function createPageComments() {
  let queue: PageCommentQueue | null = null;
  const attached = createListeners();
  const active = createListeners();
  let activity = NO_ACTIVITY;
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
