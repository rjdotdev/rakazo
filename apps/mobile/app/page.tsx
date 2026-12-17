import { useLingui } from "@lingui/react/macro";
import { useNativeLinkConfirm } from "@rakazo/chat-ui/native";
import type { FrameSwap } from "@rakazo/chat-ui/page-frame-comments";
import { usePageFrameComments } from "@rakazo/chat-ui/page-frame-comments";
import type { PageDetail } from "@rakazo/contracts";
import { pageOffersRoutine } from "@rakazo/contracts";
import {
  anySignal,
  pageActionRequest,
  pageActionState,
  pageAskAnswer,
  pageAskRequest,
  pageCopyRequest,
  pageCopyResult,
  pageLibraries,
  pageLinkRequest,
  pageReplyText,
  pageRoutineActionRequest,
  pageSourceAnswer,
  pageSourceRequest,
  pageStateRequest,
} from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { webTokensForAppearance } from "@rakazo/ui-tokens";
import * as Clipboard from "expo-clipboard";
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SandboxedHtmlPreview } from "../components/media/sandboxed-html-preview";
import { NativeActionButton } from "../components/native/native-action-button";
import { currentApiBase } from "../lib/api/api";
import { useSideInsets } from "../lib/layout/side-insets";
import { useMobileTokens, useResolvedAppearance } from "../lib/native/native";
import { HEADER_CONTROL_SIZE } from "../lib/native/native-controls";
import { usePageActions } from "../lib/pages/page-actions";
import { askPageBot } from "../lib/pages/page-ask";
import { PageCommentLayer } from "../lib/pages/page-comment-layer";
import { PageLoadFailure } from "../lib/pages/page-load-failure";
import { usePageReviewSignals } from "../lib/pages/page-review-reads";
import { usePageRoutineAction } from "../lib/pages/page-routine-action";
import { createPageSourceReader } from "../lib/pages/page-source";
import { usePageStateSaver } from "../lib/pages/page-state";
import { openWidgetSpace, PageWidgetButton } from "../lib/pages/page-widget";
import {
  getLatestPage,
  offerPageReply,
  pageActionAllowed,
  pageChat,
  pageDocument,
  pageMessage,
  pageTapStart,
  readPageImages,
} from "../lib/pages/pages";
import { usePageCommenting } from "../lib/pages/use-page-commenting";

type Loaded =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready"; page: PageDetail; document: string; swap?: FrameSwap };

/** A page full screen: the page itself under a close button and a share button. */
export default function PageScreen() {
  const { pageId, widgetOpen } = useLocalSearchParams<{ pageId: string; widgetOpen?: string }>();
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const sideInsets = useSideInsets();
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const theme = useResolvedAppearance();
  // Pages paint the web palette's background; the screen around them matches it.
  const pageBackground = webTokensForAppearance(theme).background;
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  // iOS keeps the native glass button as it is; Android's bordered button becomes a card circle.
  const round =
    Platform.OS === "ios" ? undefined : [styles.round, { backgroundColor: tokens.card }];

  // Questions a page is still waiting on end when it reloads or closes.
  // The same end closes the page's live sources, and their stream with them: a document that
  // loads again (a theme change too) is a new WebView, so it gets a reader of its own, whose
  // pushes reach it and not the one that unmounted.
  const asking = useRef<AbortController | null>(null);
  const { prepare: offerRoutine } = usePageRoutineAction();
  const pageActions = usePageActions();
  const sources = useRef<ReturnType<typeof createPageSourceReader> | null>(null);
  const booted = useRef<{
    version: number;
    refresh: number;
    libraries: ReturnType<typeof pageLibraries>;
    signal: AbortSignal;
  } | null>(null);
  const focusedOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedOnce.current) setAttempt((count) => count + 1);
      focusedOnce.current = true;
      // A screen pushed over the page ends its questions and live sources; focus reloads it.
      return () => asking.current?.abort();
    }, []),
  );
  useEffect(() => {
    const controller = new AbortController();
    asking.current = controller;
    booted.current = null;
    // A tap on the page before it reloads is not one on the new page.
    tappedAt.current = null;
    setLoaded({ status: "loading" });
    const load = async () => {
      if (widgetOpen) await openWidgetSpace(pageId, controller.signal);
      controller.signal.throwIfAborted();
      return getLatestPage(pageId, { refresh: true });
    };
    void load()
      .then(async (page) => {
        const document = await pageDocument(
          currentApiBase(),
          { ...page, pageId: page.id },
          theme,
          t`This page couldn't be shown.`,
          {
            reply: pageChat(page) !== null,
            ask: pageAsks(page),
            runRoutine: pageOffersRoutine(page),
            actions: true,
            live: true,
            state: page.readerState,
          },
        );
        if (controller.signal.aborted) return;
        booted.current = {
          version: page.version,
          refresh: 0,
          libraries: pageLibraries(page.code),
          signal: controller.signal,
        };
        setLoaded({ status: "ready", page, document });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoaded({ status: "error", error });
      });
    return () => controller.abort();
  }, [pageId, widgetOpen, theme, t, attempt]);

  // The page changed on the server: read it again and draw a newer version in, in place. One that
  // needs a library or typeface the document lacks loads the document again instead.
  const refresh = useCallback(() => {
    const frame = booted.current;
    if (!frame || frame.signal.aborted) return;
    const refreshId = ++frame.refresh;
    void bestEffort(
      "read the changed page",
      (async () => {
        const page = await getLatestPage(pageId, { refresh: true });
        if (frame.signal.aborted || page.id !== pageId || page.version < frame.version) return;
        const newer = page.version > frame.version;
        if (newer && pageLibraries(page.code).some((name) => !frame.libraries.includes(name))) {
          setAttempt((count) => count + 1);
          return;
        }
        const images = newer ? await readPageImages(page.id, page.version, page.images) : undefined;
        if (frame.signal.aborted || page.version < frame.version) return;
        if (images && page.version > frame.version) {
          frame.version = page.version;
          const swap = { code: page.code, images, revision: page };
          setLoaded((now) => (now.status === "ready" ? { ...now, page, swap } : now));
          return;
        }
        if (refreshId !== frame.refresh) return;
        setLoaded((now) =>
          now.status === "ready" && now.page.version === page.version
            ? { ...now, page: { ...now.page, actionOutcomes: page.actionOutcomes } }
            : now,
        );
      })(),
    );
  }, [pageId]);
  usePageReviewSignals(refresh);
  const readyPage =
    loaded.status === "ready" && loaded.page.id === pageId ? loaded.page : undefined;
  useEffect(() => {
    if (!readyPage || !asking.current) return;
    const controller = new AbortController();
    const signal = anySignal([asking.current.signal, controller.signal]);
    sources.current = createPageSourceReader(readyPage, signal);
    return () => {
      controller.abort();
      sources.current = null;
    };
  }, [readyPage?.id, readyPage?.version, readyPage?.viewerSpaceId]);
  const commenting = usePageCommenting(readyPage, refresh);
  const frameComments = usePageFrameComments(
    commenting.frame,
    loaded.status === "ready" ? loaded.swap : undefined,
    readyPage?.actionOutcomes,
  );
  // Pages saved before blocks carried their source range have nothing to comment on.
  const commentable =
    readyPage !== undefined &&
    pageChat(readyPage) !== null &&
    loaded.status === "ready" &&
    loaded.document.includes("data-rk");

  const openLink = useNativeLinkConfirm();
  // The app sees every touch on the WebView too (React Native's root handler, on iOS and Android),
  // and the page can't fake one.
  const tapStart = useRef<ReturnType<typeof pageTapStart>>(null);
  const tappedAt = useRef<number | null>(null);
  const stateSaver = usePageStateSaver(pageId);
  // A page still on screen while another loads saves nothing under the new page.
  const saving =
    loaded.status === "ready" && loaded.page.id === pageId && loaded.page.readerState !== undefined;
  const receive = useCallback(
    (data: string, answer: (message: object) => void) => {
      const values = saving ? pageStateRequest(pageMessage(data)) : null;
      if (values) {
        stateSaver.save(values);
        return;
      }
      const allowed = pageActionAllowed(tappedAt.current, Date.now());
      const message = pageMessage(data) as { type?: unknown; text?: unknown } | null;
      frameComments.remember(answer);
      if (message?.type === "rakazo-page:height" && loaded.status === "ready" && booted.current) {
        frameComments.drew(booted.current, answer);
      }
      if (frameComments.take(message, true)) return;
      const page = loaded.status === "ready" ? loaded.page : null;
      const source = pageSourceRequest(message);
      if (source) {
        // Reads need no tap, and only this screen's own page is read: the page names the source.
        const read = sources.current;
        if (!read || page?.id !== pageId) {
          answer(pageSourceAnswer(source.id, { error: "failed" }));
          return;
        }
        // `push` carries the readings made on the server's signals, to this page alone.
        const push = (result: Parameters<typeof pageSourceAnswer>[1]) => {
          if (sources.current === read) answer(pageSourceAnswer(source.id, result));
        };
        void read(source.id, push).then(push);
        return;
      }
      const ask = pageAskRequest(message);
      if (ask) {
        // A page waits on every question, so one it may not send is answered at once.
        if (!allowed || !page || !pageAsks(page)) {
          answer(pageAskAnswer(ask.id, null));
          return;
        }
        tappedAt.current = null;
        const signal = asking.current?.signal ?? AbortSignal.abort();
        void askPageBot(page, ask.text, signal).then((text) => answer(pageAskAnswer(ask.id, text)));
        return;
      }
      if (!allowed) return;
      const routineId = pageRoutineActionRequest(message);
      if (routineId && page?.id === pageId && pageOffersRoutine(page)) {
        tappedAt.current = null;
        const signal = asking.current?.signal;
        if (signal) {
          void offerRoutine({ pageId, version: page.version, routineId }, signal, (state) =>
            answer(pageActionState("routine", routineId, state)),
          );
        }
        return;
      }
      const action = pageActionRequest(message);
      if (action && page?.id === pageId) {
        tappedAt.current = null;
        const signal = asking.current?.signal;
        if (signal) {
          void pageActions.run(page, action, signal, (state, text) =>
            answer(pageActionState("action", action.id, state, text)),
          );
        }
        return;
      }
      const reply = message?.type === "rakazo-page:reply" ? pageReplyText(message.text) : null;
      const chat = reply && page ? pageChat(page) : null;
      const url = pageLinkRequest(message);
      const copy = pageCopyRequest(message);
      if (!(reply && page && chat) && !url && !copy) return;
      // One tap, one action: anything else the page asks for after it waits for the next tap.
      tappedAt.current = null;
      if (reply && page && chat) {
        // Into the page's chat, as on the web: back to it when it is right under the page.
        offerPageReply(chat.threadKey, { text: reply, page: { id: page.id, title: page.title } });
        const state = navigation.getState();
        const below = state?.routes[state.index - 1];
        const params = below?.params as Record<string, unknown> | undefined;
        if (`/${below?.name}` === chat.pathname && params?.[chat.key] === chat.threadKey) {
          router.back();
        } else {
          router.replace({ pathname: chat.pathname, params: { [chat.key]: chat.threadKey } });
        }
      } else if (url) {
        openLink(url);
      } else if (copy) {
        void Clipboard.setStringAsync(copy.text)
          .catch(() => false)
          .then((ok) => answer(pageCopyResult(copy.id, ok !== false)));
      }
    },
    [
      openLink,
      loaded,
      navigation,
      offerRoutine,
      pageActions,
      frameComments,
      pageId,
      router,
      saving,
      stateSaver,
    ],
  );

  return (
    <View style={[styles.screen, { backgroundColor: pageBackground }, sideInsets]}>
      {loaded.status === "ready" ? (
        // The page starts below the round buttons; its own top padding keeps the title clear.
        <View
          style={[styles.screen, { paddingTop: insets.top + HEADER_CONTROL_SIZE }]}
          onTouchStart={({ nativeEvent }) => {
            // A second finger makes it a pinch.
            const { pageX, pageY, touches } = nativeEvent;
            tapStart.current = touches.length === 1 ? { pageX, pageY } : null;
          }}
          onTouchMove={({ nativeEvent }) => {
            tapStart.current = pageTapStart(tapStart.current, nativeEvent);
          }}
          onTouchEnd={({ nativeEvent }) => {
            if (pageTapStart(tapStart.current, nativeEvent)) tappedAt.current = Date.now();
          }}
          onTouchCancel={() => {
            tapStart.current = null;
          }}
        >
          <View style={styles.screen}>
            <SandboxedHtmlPreview
              html={loaded.document}
              background={pageBackground}
              onMessage={receive}
            />
            {commentable ? <PageCommentLayer commenting={commenting} /> : null}
          </View>
        </View>
      ) : loaded.status === "error" ? (
        <View style={styles.center}>
          <PageLoadFailure
            error={loaded.error}
            fallback={t`Could not load this page.`}
            gone={t`This page isn't available`}
            onRetry={() => setAttempt((count) => count + 1)}
          />
        </View>
      ) : (
        <View style={styles.center}>
          <ActivityIndicator color={tokens.mutedForeground} />
        </View>
      )}
      {saving && stateSaver.failed ? (
        <Text
          accessibilityRole="alert"
          style={[
            styles.saveFailed,
            {
              top: insets.top + HEADER_CONTROL_SIZE + 10,
              color: tokens.destructive,
              backgroundColor: pageBackground,
            },
          ]}
        >
          {t`Your changes aren't saved. Check your connection.`}
        </Text>
      ) : null}
      <View pointerEvents="box-none" style={[styles.controls, { top: insets.top + 6 }, sideInsets]}>
        <NativeActionButton
          accessibilityLabel={t`Close`}
          icon={{ ios: "xmark", android: "close", size: 20 }}
          prominence="secondary"
          style={round}
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
        />
        {loaded.status === "ready" ? (
          <View style={styles.actions}>
            {commentable ? (
              <NativeActionButton
                accessibilityLabel={t`Comment on this page`}
                icon={{ ios: "pencil.line", android: "create-outline", size: 20 }}
                prominence="secondary"
                selected={commenting.on}
                style={round}
                onPress={() => commenting.setOn(!commenting.on)}
              />
            ) : null}
            <PageWidgetButton page={loaded.page} />
            <NativeActionButton
              accessibilityLabel={t`Review page`}
              icon={{ ios: "bubble", android: "chatbubble-outline", size: 20 }}
              prominence="secondary"
              style={round}
              onPress={() => router.push({ pathname: "/page-review", params: { pageId } })}
            />
            <NativeActionButton
              accessibilityLabel={t`Share`}
              icon={{ ios: "square.and.arrow.up", android: "share-outline", size: 20 }}
              prominence="secondary"
              style={round}
              onPress={() => router.push({ pathname: "/page-share", params: { pageId } })}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** A page that uses askBot and has a chat to ask in; an older server may not say what it uses. */
function pageAsks(page: PageDetail): boolean {
  return pageChat(page) !== null && page.abilities?.includes("ask") === true;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  controls: {
    position: "absolute",
    left: 12,
    right: 12,
    flexDirection: "row",
    justifyContent: "space-between",
  },
  actions: { flexDirection: "row", gap: 8 },
  saveFailed: {
    position: "absolute",
    alignSelf: "center",
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    overflow: "hidden",
    textAlign: "center",
    fontSize: 13,
  },
  round: {
    width: HEADER_CONTROL_SIZE,
    minHeight: HEADER_CONTROL_SIZE,
    borderRadius: HEADER_CONTROL_SIZE / 2,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
});
