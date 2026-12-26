import { useLingui } from "@lingui/react/macro";
import { useLatestGate } from "@rakazo/chat-ui/hooks";
import type { PageDetail, PageMark, Run } from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX } from "@rakazo/contracts";
import type { PageEditProgress } from "@rakazo/core";
import {
  ACTIVE_RUN_STATUSES,
  createPageTakeOver,
  createWaitingPageComments,
  isPageComment,
  newClientId,
  pageCitationText,
  pageCommentPick,
  pageCommentsMessage,
  pageEditInput,
  pageEditProgress,
  waitingPagePicks,
} from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useIsFocused } from "expo-router";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Alert } from "react-native";
import { rpc } from "../api/api";
import type { MobileMessage } from "../api/mobile-types";
import { useSpaceChanges } from "../api/roster-signals";
import { errorText } from "../api/user-error";
import { pageChat } from "./pages";

const NO_MARKS: readonly PageMark[] = [];

/** The owner's comments on parts of the open page, sent from it into the page's chat. */
export function usePageCommenting({
  page,
  onStale,
}: {
  page: PageDetail | undefined;
  /** The page changed since it was read. */
  onStale: () => void;
}) {
  const { t } = useLingui();
  const marks = page?.marks ?? NO_MARKS;
  const chat = page ? pageChat(page) : null;
  const available = marks.length > 0 && chat !== null;
  const [store] = useState(() => createWaitingPageComments());
  const waiting = useSyncExternalStore(store.subscribe, store.get);
  const { citations, note } = waiting;
  const comments = useMemo(() => citations.filter(isPageComment), [citations]);
  /** The page on screen has said that its parts can be picked. */
  const [heard, setHeard] = useState(false);
  const commenting = available && heard && waiting.picking === page?.id;
  const lost = comments.some((comment) => comment.lost);
  const canRepeat = store.unansweredNonce("") !== null;
  const sending = waiting.send !== null && !waiting.send.unanswered;

  const [takeOver] = useState(createPageTakeOver);
  useEffect(() => {
    if (!page) return;
    takeOver.opened(page.version, marks);
    if (marks.length) store.follow({ id: page.id, marks });
  }, [store, takeOver, page?.id, page?.version, marks]);
  const onTakeOver = useCallback(
    () => (page ? takeOver.next(page.version, marks, () => store.takeAsked(page.id)) : {}),
    [store, takeOver, page?.id, page?.version, marks],
  );

  const message = useMemo(
    () =>
      available
        ? pageCommentsMessage(commenting, commenting ? waitingPagePicks(comments, note) : [])
        : undefined,
    [available, commenting, comments, note?.pick, note?.lost],
  );

  // The turn the last comments started is followed until it answers or ends.
  const [following, setFollowing] = useState(false);
  const [progress, setProgress] = useState<PageEditProgress<MobileMessage, Run> | null>(null);
  const reading = useLatestGate(page?.id);
  const readProgress = useCallback(async () => {
    if (!page) return;
    const target = page.groupId ? { groupId: page.groupId } : { botId: page.botId! };
    const isCurrent = reading.begin();
    const thread = await bestEffort("follow page comments", rpc("threads/get", target));
    if (!thread || !isCurrent()) return;
    const runs = [...(thread.activeRuns ?? []), ...(thread.run ? [thread.run] : [])].filter((run) =>
      (ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status),
    );
    const next = pageEditProgress(thread.messages, runs, page.id);
    setProgress(next);
    if (!next || !("run" in next)) setFollowing(false);
  }, [page?.id, page?.groupId, page?.botId]);
  const focused = useIsFocused();
  useSpaceChanges("runs", readProgress, focused && following);

  async function send() {
    const pageEdit = pageEditInput(citations);
    if (!page || !chat || !pageEdit || sending || (lost && !canRepeat)) return;
    const nonce = store.unansweredNonce("") ?? newClientId();
    store.beginSend(nonce);
    try {
      await rpc("threads/send", {
        ...(page.groupId ? { groupId: page.groupId } : { botId: page.botId! }),
        text: pageCitationText(citations),
        fromPage: pageEdit,
        clientNonce: nonce,
      });
    } catch (error) {
      store.failed(nonce, error);
      if ((error as { code?: unknown } | null)?.code === "PAGE_SPOTS_CHANGED") onStale();
      Alert.alert(t`Could not send your comments`, errorText(error, t`Try again.`));
      return;
    }
    store.accepted(citations);
    setFollowing(true);
    void readProgress();
  }

  return {
    store,
    citations,
    note,
    available,
    heard,
    on: commenting,
    toggle: () => page && store.togglePicking(page.id),
    message,
    onTakeOver,
    onScroll(data: unknown) {
      const scrolled = takeOver.scrolled(data);
      if (scrolled) setHeard(true);
      return scrolled;
    },
    count: comments.length,
    lost,
    canSend: !lost || canRepeat,
    moving: waiting.moving !== null,
    sending,
    progress,
    send,
    /** Opens the sheet for the part that was tapped; false when nothing was picked. */
    receive(data: unknown): boolean {
      const picked = commenting && page ? pageCommentPick(data, marks) : null;
      if (!picked || !page) return false;
      store.pick({ id: page.id, title: page.title }, picked.pick);
      return true;
    },
    /** Saves what the sheet says; it stays open when that comment cannot wait here. */
    saveNote(text: string) {
      store.write(text);
      if (!store.save()) Alert.alert(t`A message can carry up to ${PAGE_COMMENTS_MAX} comments.`);
    },
  };
}
