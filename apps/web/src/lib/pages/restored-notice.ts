import type { MessageBlock } from "@rakazo/contracts";
import { useSyncExternalStore } from "react";
import { PAGE_PARAM } from "./pages";

type Restored = { pageId: string; savedAt: string } | null;

let restored: Restored = null;
const listeners = new Set<() => void>();

/**
 * The restore the open page's composer says was made. Kept outside the chat, which unmounts while
 * an earlier version is on screen.
 */
export const restoredNotice = {
  get: () => restored,
  set(next: Restored) {
    restored = next;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/** When the version restored onto this page was saved; null when there is nothing to say. */
export const useRestoredAt = (pageId: string | null) =>
  useSyncExternalStore(restoredNotice.subscribe, () =>
    restored && restored.pageId === pageId ? restored.savedAt : null,
  );

/**
 * Takes a new message's restore of the open page from its card; the person's next message clears
 * it. Only live events come here, so a chat's history never announces anything.
 */
export function noteRestore({ role, blocks }: Record<string, unknown>) {
  if (role === "user") restoredNotice.set(null);
  const openPageId = new URLSearchParams(window.location.search).get(PAGE_PARAM);
  for (const block of (blocks as MessageBlock[] | undefined) ?? []) {
    if (block.kind === "page" && block.restoredFrom && block.pageId === openPageId)
      restoredNotice.set({ pageId: block.pageId, savedAt: block.restoredFrom });
  }
}
