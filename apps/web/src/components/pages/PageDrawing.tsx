import { useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { PageSectionAnchor, PageState } from "@rakazo/contracts";
import type { PageSelection } from "@rakazo/core";
import type { ComponentProps } from "react";
import { useCallback, useRef, useState } from "react";
import { PageFrame } from "./PageFrame";
import { PageLoading, PageNotice } from "./PageNotice";

/** How long a page may take to draw before the view offers to load it again. */
const FRAME_TIMEOUT_MS = 15_000;
/** The moment a new document gets to scroll to where the one before it was. */
const TAKE_OVER_MS = 80;

export type PageDrawingState = ReturnType<typeof usePageDrawing>;

/**
 * Whether the page in `document` has drawn. The frame stays hidden until the page inside reports
 * it has, so neither a blank frame nor a browser error page shows; a page that never draws gets a
 * way to try again. A new document (an update, a theme change) has to draw again before it shows.
 */
export function usePageDrawing(
  document: string | null,
  waitingAllowed = true,
  routineVersion?: number,
  /** Tells a new document how to take over; the one before it stays on screen until then. */
  onTakeOver?: () => object,
) {
  const [drawn, setDrawn] = useState(false);
  /** The last document that drew, shown while the next one draws. */
  const [previous, setPrevious] = useState<{ document: string; key: string } | null>(null);
  /** Set while the next document moves to where this one is scrolled. */
  const [arriving, setArriving] = useState(false);
  const [tookOver, setTookOver] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const stalled = timedOut && !drawn;
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState({ document, routineVersion });
  const key = `${attempt}:${routineVersion ?? ""}`;
  if (shown.document !== document || shown.routineVersion !== routineVersion) {
    // A queued height from the old document must come from a different frame.
    if (shown.document !== document) setAttempt((count) => count + 1);
    if (onTakeOver && drawn && shown.document !== null && shown.document !== document)
      setPrevious({
        document: shown.document,
        key: `${attempt}:${shown.routineVersion ?? ""}`,
      });
    setShown({ document, routineVersion });
    setDrawn(false);
    setArriving(false);
    setTookOver(false);
    setTimedOut(false);
  }
  const waiting = document !== null && !drawn && !stalled && waitingAllowed;
  useTimeout(() => setTimedOut(true), waiting ? FRAME_TIMEOUT_MS : null, shown);
  const toldKey = useRef("");
  const onDrawn = useCallback(
    (_height?: number, answer?: (message: object) => void) => {
      if (!previous || !onTakeOver) {
        setDrawn(true);
        return;
      }
      if (toldKey.current === key) return;
      toldKey.current = key;
      answer?.(onTakeOver());
      setArriving(true);
    },
    [previous, onTakeOver, key],
  );
  useTimeout(
    () => {
      setArriving(false);
      setPrevious(null);
      setTookOver(true);
      setDrawn(true);
    },
    arriving ? TAKE_OVER_MS : null,
    key,
  );
  const retry = useCallback(() => {
    setPrevious(null);
    setTimedOut(false);
    setAttempt((count) => count + 1);
  }, []);
  return { document, drawn, stalled, key, previous, tookOver, onDrawn, retry };
}

/** The page once it has drawn, a loading state until then, and a retry if it never does. */
export function PageDrawing({
  drawing,
  title,
  onReply,
  onAsk,
  onRunRoutine,
  onSource,
  lists,
  onComment,
  onSections,
  onSaveState,
  commenting,
  onEscape,
  onClose,
}: {
  drawing: PageDrawingState;
  title: string;
  onReply?: (text: unknown) => void;
  onRunRoutine?: (id: string) => void;
  onAsk?: ComponentProps<typeof PageFrame>["onAsk"];
  onSource?: ComponentProps<typeof PageFrame>["onSource"];
  lists?: ComponentProps<typeof PageFrame>["lists"];
  onComment?: (selection: PageSelection) => void;
  onSections?: (sections: PageSectionAnchor[]) => void;
  onSaveState?: (values: PageState) => void;
  commenting?: ComponentProps<typeof PageFrame>["commenting"];
  onEscape?: () => void;
  onClose?: () => void;
}) {
  const { t } = useLingui();
  const { document, drawn, stalled, key, previous, tookOver, onDrawn, retry } = drawing;
  return (
    <>
      {previous && !stalled ? (
        // Same key as when it was the page, so its frame stays as it is.
        <div key={previous.key} className="pointer-events-none absolute inset-0 h-full">
          <PageFrame
            document={previous.document}
            title={title}
            interactive
            onSaveState={onSaveState}
          />
        </div>
      ) : null}
      {document !== null && !stalled ? (
        <div
          key={key}
          className={`h-full motion-reduce:transition-none ${tookOver ? "" : "transition-opacity duration-200"} ${drawn ? "opacity-100" : "opacity-0"}`}
        >
          <PageFrame
            document={document}
            title={title}
            interactive
            onReply={onReply}
            onAsk={onAsk}
            onRunRoutine={onRunRoutine}
            onSource={onSource}
            lists={lists}
            onComment={onComment}
            onSections={onSections}
            onSaveState={onSaveState}
            onHeight={onDrawn}
            commenting={drawn ? commenting : undefined}
            onEscape={onEscape ?? onClose}
          />
        </div>
      ) : null}
      {stalled ? (
        <PageNotice
          title={t`This page couldn't load`}
          detail={t`Check your connection and try again.`}
          onRetry={retry}
          onClose={onClose}
        />
      ) : !drawn && !previous ? (
        <PageLoading />
      ) : null}
    </>
  );
}
