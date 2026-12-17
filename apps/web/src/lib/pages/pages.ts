import { useLingui } from "@lingui/react/macro";
import type {
  AiDataUse,
  MessageBlock,
  PageImageSource,
  PageImages,
  PageSectionAnchor,
  PageState,
} from "@rakazo/contracts";
import { pageSourceErrorOf } from "@rakazo/contracts";
import {
  createPageSourceFollower,
  ensureAiDataConsent,
  followStream,
  newClientId,
  PAGE_RUNTIME_PATH,
  pageLibraries,
  pageLibraryPath,
  pageReply,
  pageReplyText,
  pageViewerDocument,
} from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import type { QueryKey } from "@tanstack/react-query";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useSearchParams } from "react-router-dom";
import { promptDataConsent } from "../calls/voice-consent";
import { useSpaceQueries } from "../query/query";
import type { RpcClient } from "../query/rpc";
import { errorCode } from "../query/user-error";
import { useEventListener } from "../use-event-listener";

/** The search parameter naming the page open full screen over a chat. */
export const PAGE_PARAM = "page";

function readTheme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function readSurface(on: "card" | "background"): string {
  return getComputedStyle(document.documentElement).getPropertyValue(`--${on}`).trim();
}

export function useMedia(query: string) {
  const media = useMemo(() => window.matchMedia(query), [query]);
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  useEventListener(media, "change", rerender);
  return media.matches;
}

function subscribeTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

/** The app's light or dark theme, following changes. */
export function useAppTheme(): "light" | "dark" {
  return useSyncExternalStore(subscribeTheme, readTheme, () => "dark" as const);
}

async function fetchScript(path: string): Promise<string> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path} returned ${response.status}`);
  return response.text();
}

const fetchPageRuntime = () => fetchScript(PAGE_RUNTIME_PATH);

export type PageContent = {
  code: string;
  images: PageImages;
  readImage: (imageId: string) => { queryKey: QueryKey; queryFn: () => Promise<PageImageSource> };
};

/** A page version as the frame draws it; `revision` tells one version from another with equal code. */
type DrawnPage = { code: string; images: Record<string, string>; revision: PageContent };

export function usePageContent(
  page: { code: string; images: PageImages } | null | undefined,
  readImage: PageContent["readImage"],
): PageContent | undefined {
  const latest = useRef(readImage);
  latest.current = readImage;
  return useMemo(
    () =>
      page
        ? {
            code: page.code,
            images: page.images,
            readImage: (imageId: string) => latest.current(imageId),
          }
        : undefined,
    [page],
  );
}

export function useReviewedPageContent(
  pageId: string | null,
  page: { code: string; images: PageImages; version: number } | undefined,
): PageContent | undefined {
  const queries = useSpaceQueries();
  const code = page?.code;
  const images = page?.images;
  const version = page?.version;
  const content = useMemo(
    () =>
      pageId && code !== undefined && images && version !== undefined
        ? { code, images, version }
        : undefined,
    [pageId, code, images, version],
  );
  return usePageContent(content, (imageId) => ({
    queryKey: [...queries.pageReviews.image.key(), imageId],
    queryFn: () =>
      queries.pageReviews.image.call({ pageId: pageId!, version: page!.version, imageId }),
  }));
}

function usePageImages(content: PageContent | undefined): Record<string, string> | undefined {
  const entries = Object.entries(content?.images ?? {});
  const names = content ? entries.map(([name]) => name).join("\n") : undefined;
  const combine = useCallback(
    (results: { isPending: boolean; data?: PageImageSource }[]) => {
      if (names === undefined || results.some((result) => result.isPending)) return undefined;
      return Object.fromEntries(
        (names ? names.split("\n") : []).flatMap((name, index) => {
          const src = results[index]?.data?.src;
          return src ? [[name, src]] : [];
        }),
      );
    },
    [names],
  );
  return useQueries({
    queries: entries.map(([, imageId]) => ({
      ...content!.readImage(imageId),
      staleTime: Number.POSITIVE_INFINITY,
      refetchOnMount: false,
    })),
    combine,
  });
}

/**
 * A page as the sandboxed viewer's document; null until the runtime and its pictures have loaded.
 * `failed` says the runtime could not be fetched, and `retry` fetches it again.
 */
export function usePageDocument(
  content: PageContent | undefined,
  /** The app surface behind the page; a tablet sheet sits on the background. */
  on: "card" | "background" = "card",
  /** The chat's composer is beside the page, so its reply buttons can fill it. */
  reply = false,
  /** Pixels a composer docked over the page's bottom covers. */
  bottomInset = 0,
  review = false,
  reviewAnchor?: PageSectionAnchor,
  state?: PageState,
  /** The page's chat can take its questions. */
  ask = false,
  /** The host answers live source reads as the person viewing; without it a page shows snapshots. */
  live = false,
  runRoutine = false,
  /** A new version is drawn into the running frame instead of loading the document again. */
  inPlace = false,
  /** The host asks the reader to allow and confirm the page's write actions, and runs them. */
  actions = false,
): {
  document: string | null;
  failed: boolean;
  retry: () => void;
  /** The newest version, which differs from what `document` boots with once a newer one is saved. */
  latest?: DrawnPage;
  booted?: DrawnPage;
} {
  const { t, i18n } = useLingui();
  const theme = useAppTheme();
  // The surface follows the theme, so it is read again whenever the theme changes.
  const surface = useMemo(() => (theme ? readSurface(on) : ""), [theme, on]);
  const touch = useMedia("(pointer: coarse)");
  // Fetched again on every mount; the browser revalidates the server's no-cache runtime.
  const runtime = useQuery({ queryKey: ["page-runtime"], queryFn: fetchPageRuntime });
  const errorTitle = t`This page couldn't be shown.`;
  const savedState = useRef(state);
  savedState.current = state;
  const latestCode = content?.code;
  const latestImages = usePageImages(content);
  // The document boots with a version that has everything it draws, and a newer one is drawn in
  // place. It boots from the newest again whenever it is rebuilt for another reason (a theme change)
  // or the newest needs a library or typeface the booted one lacks, which only a rebuild can load.
  const latest =
    latestCode !== undefined && latestImages !== undefined
      ? { code: latestCode, images: latestImages, revision: content! }
      : undefined;
  const [first, setFirst] = useState(latest);
  const rebuildKey = [
    theme,
    surface,
    touch,
    reply,
    ask,
    runRoutine,
    actions,
    live,
    bottomInset,
    review,
  ]
    .concat(reviewAnchor?.section ?? "", String(reviewAnchor?.sectionOccurrence), i18n.locale)
    .join("|");
  const [builtFor, setBuiltFor] = useState(rebuildKey);
  if (inPlace && latest) {
    const lacking =
      first !== undefined &&
      pageLibraries(latest.code).some((name) => !pageLibraries(first.code).includes(name));
    if (!first || lacking || builtFor !== rebuildKey) setFirst(latest);
  }
  if (builtFor !== rebuildKey) setBuiltFor(rebuildKey);
  const code = inPlace ? first?.code : latestCode;
  const images = inPlace ? first?.images : latestImages;
  // A library is fetched only for a page that imports it, and then kept for the session.
  const libraryNames = code === undefined ? [] : pageLibraries(code);
  const libraries = useQueries({
    queries: libraryNames.map((name) => ({
      queryKey: ["page-library", name],
      queryFn: () => fetchScript(pageLibraryPath(name)),
      staleTime: Infinity,
    })),
  });
  const librariesReady = libraries.every((library) => library.data !== undefined);
  const librariesFailed = libraries.some(
    (library) => library.isError && library.data === undefined,
  );
  const viewerDocument = useMemo(
    () =>
      runtime.data === undefined || code === undefined || images === undefined || !librariesReady
        ? null
        : pageViewerDocument({
            runtime: runtime.data,
            libraries: libraries.map((library) => library.data!),
            code,
            images,
            theme,
            errorTitle,
            surface,
            touch,
            reply,
            ask,
            runRoutine,
            actions,
            live,
            bottomInset,
            review,
            reviewAnchor: reviewAnchor?.section,
            reviewAnchorOccurrence: reviewAnchor?.sectionOccurrence,
            lang: i18n.locale,
            state: savedState.current,
          }),
    [
      runtime.data,
      code,
      librariesReady,
      libraryNames.join(),
      images,
      theme,
      errorTitle,
      surface,
      touch,
      reply,
      ask,
      runRoutine,
      actions,
      live,
      bottomInset,
      review,
      reviewAnchor,
      i18n.locale,
    ],
  );
  const { refetch } = runtime;
  const client = useQueryClient();
  const retry = useCallback(() => {
    void refetch();
    void client.refetchQueries({ queryKey: ["page-library"], type: "active" });
  }, [refetch, client]);
  return {
    document: viewerDocument,
    failed: (runtime.isError && runtime.data === undefined) || librariesFailed,
    retry,
    latest,
    booted: inPlace ? first : undefined,
  };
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

const ASK_USES: AiDataUse[] = ["model", "memory"];

/** Confirms the person's AI data sharing before a message about a page goes to its chat. */
export async function ensurePageAiConsent(
  rpc: RpcClient,
  chat: { botId: string } | { groupId: string },
  signal?: AbortSignal,
) {
  await ensureAiDataConsent({
    uses: ASK_USES,
    status: () => rpc.aiConsent.status({ ...chat, uses: ASK_USES }, { signal }),
    // A page that closes takes its unanswered prompt with it.
    prompt: (recipient, privacyUrl) => promptDataConsent(recipient, privacyUrl, signal),
    // An accepted grant can also be serving another open page.
    allow: (input) => rpc.aiConsent.allow(input),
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
      await ensurePageAiConsent(rpc, chat, signal);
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

type Dock = {
  node: HTMLElement | null;
  page: { id: string; title: string } | null;
  /** The owner's queued page comments: the composer's send sends them when nothing is typed. */
  comments: { count: number; send: () => void } | null;
  /** Where the composer shows the queued comments' count pill, left of its send button. */
  commentSlot: HTMLElement | null;
};

/**
 * One chat's open-page state: what opened the page (for focus), a Share asked for with it, and
 * where the composer docks. Shared by the shell, the open page and the composer through context.
 */
export function createPageSession() {
  let opener: { element: HTMLElement; ring: boolean } | null = null;
  let shareRequest: string | null = null;
  let dock: Dock = { node: null, page: null, comments: null, commentSlot: null };
  const dockListeners = new Set<() => void>();
  const replyListeners = new Set<(text: string) => void>();
  return {
    rememberOpener() {
      const element = document.activeElement;
      opener =
        element instanceof HTMLElement
          ? { element, ring: element.matches(":focus-visible") }
          : null;
    },
    /** Focus goes back to what opened the page, with a ring only if it had one. */
    restoreFocus() {
      if (!opener?.element.isConnected) return true;
      opener.element.focus({ focusVisible: opener.ring } as FocusOptions);
      return false;
    },
    askShare(pageId: string | null) {
      shareRequest = pageId;
    },
    /** Share asked for with this page, taken once so history never pops it open again. */
    takeShare(pageId: string) {
      const asked = shareRequest === pageId;
      shareRequest = null;
      return asked;
    },
    dock: {
      set(next: Partial<Dock>) {
        const merged = { ...dock, ...next };
        if (
          merged.node === dock.node &&
          merged.page?.title === dock.page?.title &&
          merged.page?.id === dock.page?.id &&
          merged.commentSlot === dock.commentSlot &&
          merged.comments?.count === dock.comments?.count &&
          merged.comments?.send === dock.comments?.send
        )
          return;
        dock = merged;
        for (const listener of dockListeners) listener();
      },
      subscribe(listener: () => void) {
        dockListeners.add(listener);
        return () => dockListeners.delete(listener);
      },
      get: () => dock,
    },
    /** A page's reply button hands its text to the chat's composer; the user still sends it. */
    offerReply(text: unknown) {
      const clean = pageReplyText(text);
      if (!clean || !dock.page) return;
      for (const listener of replyListeners) listener(clean);
    },
    subscribeReply(listener: (text: string) => void) {
      replyListeners.add(listener);
      return () => {
        replyListeners.delete(listener);
      };
    },
    /** From the open page: reply to its card, or name the page if this chat has none. */
    send(
      text: string,
      messages: readonly { id: string; blocks: readonly MessageBlock[] }[],
      chosenReplyId?: string,
    ): { text: string; replyToMessageId?: string } {
      return pageReply(text, messages, dock.page, chosenReplyId);
    },
  };
}
export type PageSession = ReturnType<typeof createPageSession>;

type OpenPage = (pageId: string, options?: { share?: boolean }) => void;
type Pages = { open: OpenPage; session: PageSession };

const PagesContext = createContext<Pages | null>(null);

/** The chat's pages; outside a chat nothing opens. */
export const PagesProvider = PagesContext.Provider;

export function useOpenPage(): OpenPage {
  return useContext(PagesContext)?.open ?? noop;
}
const noop: OpenPage = () => {};

export function usePageSession(): PageSession | null {
  return useContext(PagesContext)?.session ?? null;
}

/** Whether the open page has comments queued, which the composer's send then sends. */
export function usePageCommentsQueued(): boolean {
  const dock = usePageSession()?.dock;
  return useSyncExternalStore(
    dock?.subscribe ?? (() => () => {}),
    () => (dock?.get().comments?.count ?? 0) > 0,
  );
}

/** Opens a page by URL, remembering what opened it so focus can go back there. */
export function usePagesForChat(): Pages {
  const [session] = useState(createPageSession);
  const [, setSearchParams] = useSearchParams();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const open = useCallback<OpenPage>(
    (pageId, options) => {
      // A page known to be deleted (its card says so) opens nothing, from a card or a link chip.
      const known = queryClient.getQueryState(queries.pages.get.queryKey({ input: { pageId } }));
      if (errorCode(known?.error) === "NOT_FOUND") return;
      session.rememberOpener();
      session.askShare(options?.share ? pageId : null);
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.set(PAGE_PARAM, pageId);
        return next;
      });
    },
    [session, setSearchParams, queries, queryClient],
  );
  return useMemo(() => ({ open, session }), [open, session]);
}
