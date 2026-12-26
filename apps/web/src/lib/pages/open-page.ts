import type { AiDataUse, PageDetail } from "@rakazo/contracts";
import { pageSourceErrorOf } from "@rakazo/contracts";
import {
  createPageLists,
  createPageSourceFollower,
  ensureAiDataConsent,
  followStream,
  isRetryableError,
  newClientId,
} from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { promptDataConsent } from "../calls/voice-consent";
import { appVisible } from "../platform/app-visible";
import { useSpaceQueries } from "../query/query";
import type { RpcClient } from "../query/rpc";
import { errorCode } from "../query/user-error";
import { openPageQuery } from "./pages";

/**
 * The opened page. What its card already read names it at once, but it is drawn only when the
 * places to comment on are here too: drawing it again for them would lose what the reader did in
 * it. The card's copy is drawn when the server cannot be reached.
 */
export function useOpenedPage(pageId: string, open: boolean) {
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const card = () =>
    queryClient.getQueryData<PageDetail>(queries.pages.get.queryKey({ input: { pageId } }));
  const read = useQuery({
    ...openPageQuery(queries, pageId),
    enabled: open,
    placeholderData: card,
  });
  const unreachable =
    read.isPaused || (read.failureReason !== null && isRetryableError(read.failureReason));
  const latest = read.data ?? (unreachable ? card() : undefined);
  const [drawn, setDrawn] = useState<PageDetail>();
  if (latest && latest.version !== drawn?.version && (unreachable || !read.isPlaceholderData))
    setDrawn(latest);
  // A version on screen keeps the code it was drawn with, however often it is read.
  const page = useMemo(
    () => latest && drawn && { ...latest, code: drawn.code, marks: drawn.marks },
    [latest, drawn],
  );
  return { read, page: page ?? latest, drawn: page };
}

/** The chat a page's questions go to; null for a page with none. */
export function pageAskChat(page: {
  botId: string | null;
  groupId: string | null;
}): { botId: string } | { groupId: string } | null {
  return page.groupId ? { groupId: page.groupId } : page.botId ? { botId: page.botId } : null;
}

/**
 * One live reading of a page's source, as the person using this app. The page names only the
 * source; the server finds the tool in the saved page and runs it with this person's own apps.
 * Failures are reduced to a code, and nothing is kept: the next read asks again.
 */
export async function readPageSource(
  rpc: RpcClient,
  page: { id: string; version: number; viewerSpaceId?: string },
  sourceId: string,
  signal?: AbortSignal,
): Promise<{ value: unknown; asOf: string } | { error: string }> {
  try {
    return await rpc.pages.readSource(
      { pageId: page.id, version: page.version, sourceId },
      { signal, context: { spaceId: page.viewerSpaceId } },
    );
  } catch (error) {
    return { error: pageSourceErrorOf(errorCode(error)) };
  }
}

type SourceReading = Awaited<ReturnType<typeof readPageSource>>;

/**
 * The live-source reader of an open page. A reading that lands after the page, version or space
 * it was asked for has changed, or after the page closed, is dropped.
 *
 * Given `push`, a read also follows the source: the server signals at the interval the page
 * declares, only while this page is open, and each signal this person's app acts on is read again
 * and pushed to the page. Signals are ignored while the app is hidden and after errors; nothing
 * here schedules a read. The page's first read, its own refreshes and catching up on return stay
 * the page's.
 */
export function usePageSourceReader(
  rpc: RpcClient,
  page: { id: string; version: number; viewerSpaceId?: string } | undefined,
): ((id: string, push?: (reading: SourceReading) => void) => Promise<SourceReading>) | undefined {
  const pageId = page?.id;
  const version = page?.version;
  const viewerSpaceId = page?.viewerSpaceId;
  const current = useRef<object | null>(null);
  const reader = useMemo(() => {
    if (pageId === undefined || version === undefined) return undefined;
    const mine = {};
    const follower = createPageSourceFollower({
      read: (id) => readPageSource(rpc, { id: pageId, version, viewerSpaceId }, id),
      follow: (id, onFrame, onEnded) =>
        followStream(
          (signal) =>
            rpc.pages.followSource(
              { pageId, version, sourceId: id },
              { signal, context: { spaceId: viewerSpaceId } },
            ),
          onFrame,
          onEnded,
        ),
      current: () => current.current === mine,
      hidden: () => document.hidden,
    });
    return { mine, stop: follower.stop, read: follower.read };
  }, [rpc, pageId, version, viewerSpaceId]);
  useEffect(() => {
    current.current = reader?.mine ?? null;
    return () => {
      current.current = null;
      reader?.stop();
    };
  }, [reader]);
  return reader?.read;
}

/** The lists of an open page, read and changed as the person viewing; it ends with the page. */
export function usePageLists(
  rpc: RpcClient,
  page: { id: string; version: number; viewerSpaceId?: string } | undefined,
) {
  const pageId = page?.id;
  const version = page?.version;
  const viewerSpaceId = page?.viewerSpaceId;
  const lists = useMemo(() => {
    if (pageId === undefined) return undefined;
    const context = { spaceId: viewerSpaceId };
    return createPageLists({
      read: (input) => rpc.pages.readCollection({ ...input, pageId }, { context }),
      write: (input) => rpc.pages.writeCollection({ ...input, pageId }, { context }),
      follow: (signal) => rpc.pages.followCollections({ pageId }, { signal, context }),
      visible: appVisible,
    });
    // A new version is a new document, which nobody has clicked in yet.
  }, [rpc, pageId, version, viewerSpaceId]);
  useEffect(() => () => lists?.stop(), [lists]);
  return lists;
}

const ASK_USES: AiDataUse[] = ["model", "memory"];

/** Asks for the AI data sharing a page's message to its chat needs, where it is not allowed yet. */
export function ensurePageChatConsent(
  rpc: RpcClient,
  chat: { botId: string } | { groupId: string },
  signal?: AbortSignal,
  /** Records "Not now" for a service the bot runs without; a page's own question needs them all. */
  decline?: Parameters<typeof ensureAiDataConsent>[0]["decline"],
) {
  return ensureAiDataConsent({
    uses: ASK_USES,
    status: () => rpc.aiConsent.status({ ...chat, uses: ASK_USES }, { signal }),
    // A page that closes takes its unanswered prompt with it.
    prompt: (recipient, privacyUrl) => promptDataConsent(recipient, privacyUrl, signal),
    // An accepted grant can also be serving another open page.
    allow: (input) => rpc.aiConsent.allow(input),
    decline,
  });
}

/**
 * A page's question to its bot, answered with the text of the bot's reply; null when there is
 * none. The question is a message in the chat, so its AI data sharing is confirmed first.
 */
export async function askPageBot(
  rpc: RpcClient,
  page: { id: string; botId: string | null; groupId: string | null },
  text: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const chat = pageAskChat(page);
  if (!chat || signal?.aborted) return null;
  const answer = await bestEffort(
    "page ask",
    (async () => {
      await ensurePageChatConsent(rpc, chat, signal);
      if (signal?.aborted) return null;
      const events = await rpc.pages.ask(
        { pageId: page.id, text, clientNonce: newClientId() },
        { signal },
      );
      for await (const event of events) {
        if (event.kind === "answer") return event.text;
        if (event.kind === "failed") return null;
      }
      return null;
    })(),
  );
  return answer ?? null;
}
