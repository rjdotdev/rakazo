import { useLingui } from "@lingui/react/macro";
import { useLatestGate } from "@rakazo/chat-ui/hooks";
import type { PageDetail, PageSpot } from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX } from "@rakazo/contracts";
import type { PageCitation, PageMark, WaitingPageComment } from "@rakazo/core";
import {
  ACTIVE_RUN_STATUSES,
  citationKey,
  followPageComments,
  isPageComment,
  newClientId,
  pageCitationText,
  pageComment,
  pageCommentPick,
  pageCommentsMessage,
  pageEditInput,
  pageEditProgress,
  pageMarks,
  pagePickKey,
  pageResumeMessage,
  withPageComment,
} from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useIsFocused } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { rpc } from "../api/api";
import type { MobileMessage } from "../api/mobile-types";
import { useSpaceChanges } from "../api/roster-signals";
import { errorText } from "../api/user-error";
import { pageChat } from "./pages";

type Progress = { working: "editing" | "waiting"; reply?: undefined } | { reply: MobileMessage };

/** The owner's comments on parts of the open page, sent from it into the page's chat. */
export function usePageCommenting({
  page,
  citations,
  setCitations,
  editing,
  setEditing,
  onStale,
}: {
  page: PageDetail | undefined;
  /** Everything waiting on this page: comments, and passages quoted from it. */
  citations: PageCitation[];
  setCitations: (next: PageCitation[]) => void;
  editing: PageCitation | undefined;
  setEditing: (citation: PageCitation | undefined) => void;
  /** The page changed since it was read. */
  onStale: () => void;
}) {
  const { t } = useLingui();
  const marks = useMemo(() => (page ? pageMarks(page.code) : []), [page?.code]);
  const chat = page ? pageChat(page) : null;
  const available = marks.length > 0 && chat !== null;
  const [on, setOn] = useState(false);
  const commenting = available && on;
  /** A comment whose part is gone, waiting for another part to be tapped. */
  const [moving, setMoving] = useState<PageCitation>();
  const [sending, setSending] = useState(false);
  const comments = citations.filter(isPageComment);
  const lost = comments.some((comment) => comment.lost);

  useEffect(() => {
    if (!page || !marks.length) return;
    const next = followPageComments(citations, { id: page.id, marks });
    if (next !== citations) setCitations(next);
    if (editing && isPageComment(editing)) {
      const [followed] = followPageComments([editing], { id: page.id, marks });
      if (followed && followed !== editing) setEditing(followed);
    }
  }, [marks]);

  const commented = useRef<readonly PageSpot[]>([]);
  const shown = useRef<{ version: number; marks: readonly PageMark[] } | null>(null);
  useEffect(() => {
    if (page && !shown.current) shown.current = { version: page.version, marks };
  }, [page, marks]);
  const onTakeOver = useCallback(
    (top: number) => {
      const before = shown.current;
      const newer = page && before && before.version !== page.version;
      const spots = newer ? commented.current : [];
      if (newer) commented.current = [];
      if (page) shown.current = { version: page.version, marks };
      return pageResumeMessage(top, newer ? before.marks : marks, marks, spots);
    },
    [page, marks],
  );

  const picks = comments.filter((comment) => !comment.lost).map((comment) => comment.pick);
  const open = editing && isPageComment(editing) && !editing.lost ? editing.pick : undefined;
  if (open && !picks.some((pick) => pagePickKey(pick) === pagePickKey(open))) picks.push(open);
  const told = JSON.stringify(
    available ? pageCommentsMessage(commenting, commenting ? picks : []) : null,
  );
  const message = useMemo<object | undefined>(() => JSON.parse(told) ?? undefined, [told]);

  function save(written: WaitingPageComment, comment: string, edited: PageCitation): boolean {
    const result = withPageComment(citations, { ...written, comment }, edited);
    if ("citations" in result) {
      setCitations(result.citations);
      return true;
    }
    if ("full" in result) Alert.alert(t`A message can carry up to ${PAGE_COMMENTS_MAX} comments.`);
    return false;
  }

  // The turn the last comments started is followed until it answers or ends.
  const [following, setFollowing] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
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
    if (next?.run)
      setProgress({ working: next.run.status.startsWith("waiting") ? "waiting" : "editing" });
    else {
      setFollowing(false);
      setProgress(next?.reply ? { reply: next.reply } : null);
    }
  }, [page?.id, page?.groupId, page?.botId]);
  const focused = useIsFocused();
  useSpaceChanges("runs", readProgress, focused && following);

  const unanswered = useRef<{ nonce: string; text: string } | null>(null);
  async function send() {
    const pageEdit = pageEditInput(citations);
    if (!page || !chat || !pageEdit || sending) return;
    // The place each block has now is not part of what was asked, so a repeat stays a repeat.
    const text = pageCitationText(citations);
    const nonce = unanswered.current?.text === text ? unanswered.current.nonce : newClientId();
    if (lost && unanswered.current?.text !== text) return;
    unanswered.current = { nonce, text };
    setSending(true);
    try {
      await rpc("threads/send", {
        ...(page.groupId ? { groupId: page.groupId } : { botId: page.botId! }),
        text,
        pageEdit,
        clientNonce: nonce,
      });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "PAGE_SPOTS_CHANGED") onStale();
      Alert.alert(t`Could not send your comments`, errorText(error, t`Try again.`));
      return;
    } finally {
      setSending(false);
    }
    unanswered.current = null;
    commented.current = pageEdit.spots;
    setCitations([]);
    setMoving(undefined);
    setOn(false);
    setProgress({ working: "editing" });
    setFollowing(true);
    void readProgress();
  }

  return {
    available,
    on: commenting,
    toggle() {
      setMoving(undefined);
      setOn(!on);
    },
    message,
    onTakeOver,
    comments,
    lost,
    moving: moving !== undefined,
    sending,
    progress,
    send,
    /** Opens the sheet for the part that was tapped; false when nothing was picked. */
    receive(data: unknown): boolean {
      const picked = commenting && page ? pageCommentPick(data, marks) : null;
      if (!picked || !page) return false;
      const next = pageComment(page, picked.pick, moving?.comment ?? "");
      const existing = comments.find((item) => citationKey(item) === citationKey(next));
      setEditing(existing && !moving ? existing : next);
      return true;
    },
    /** Saves what the sheet says, in place of the comment it edits or moves. */
    saveEditing(comment: string) {
      if (!editing || !isPageComment(editing)) return;
      if (save(editing, comment.trim(), moving ?? editing)) {
        setMoving(undefined);
        setEditing(undefined);
      }
    },
    pickAgain(comment: PageCitation) {
      setMoving(comment);
      setOn(true);
    },
  };
}
