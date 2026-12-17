import type { FrameComments } from "@rakazo/chat-ui/page-frame-comments";
import { usePageFrameComments } from "@rakazo/chat-ui/page-frame-comments";
import { useExternalLinkOpener } from "@rakazo/chat-ui/web";
import type { PageSectionAnchor, PageState } from "@rakazo/contracts";
import {
  pageActionRequest,
  pageActionState,
  pageAskAnswer,
  pageAskRequest,
  pageCopyRequest,
  pageCopyResult,
  pageDataChanged,
  pageLinkRequest,
  pageReviewSections,
  pageRoutineActionRequest,
  pageSourceAnswer,
  pageSourceRequest,
  pageStateRequest,
} from "@rakazo/core";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useRef, useState } from "react";
import { writeClipboard } from "../../lib/copy-text";
import { pageFrameHeight } from "../../lib/pages/page-cards";
import { SandboxedHtmlViewer } from "../messages/SandboxedHtmlViewer";
import { PageDataNote } from "./PageDataNote";
import type { PageActionReport } from "./page-action-report";

/** The owner's comment mode, as the frame is asked to show it and reports it. */
export type PageFrameComments = FrameComments & {
  /** Markers, shimmers and the note field, laid over the frame in its own pixels. */
  overlay: ReactNode;
  onExit: () => void;
};

/**
 * A page document in the sandboxed viewer. Only an `interactive` frame acts for its page (copy,
 * open a link, offer a reply), and only right after the person used that frame: the viewer
 * shell vouches for a click or key inside it, the frame still has focus, and that click or key
 * has not been used for another action yet. Previews draw only.
 * An interactive frame prints whole: on paper it keeps the width the page was drawn at, so the
 * page's last reported height still fits it, and the browser scales it to the paper.
 */
export function PageFrame({
  document,
  title,
  interactive = false,
  onHeight,
  previewScrollTop,
  onReply,
  onAsk,
  onRunRoutine,
  onRunAction,
  onSource,
  onSections,
  onSaveState,
  onEscape,
  comments,
}: {
  document: string;
  title: string;
  interactive?: boolean;
  onHeight?: (height: number) => void;
  /** The card's scroll position in the preview document's unscaled pixels. */
  previewScrollTop?: number;
  /** Where a page's reply button puts its text; without it the page offers no replies. */
  onReply?: (text: unknown) => void;
  /** Sends a page's question to its bot; without it the page asks nothing. */
  onAsk?: (text: string) => Promise<string | null>;
  onRunRoutine?: (id: string, report: PageActionReport) => void;
  /** Runs one of the page's declared write actions after the person allows and confirms it. */
  onRunAction?: (
    request: { id: string; values?: Record<string, string | number> },
    report: PageActionReport,
  ) => void;
  /**
   * Reads a live source as the person viewing; without it the page keeps its snapshots. Only an
   * interactive frame is answered, and the page supplies nothing but the source's id.
   */
  onSource?: (
    id: string,
    push: (result: { value?: unknown; asOf?: unknown; error?: unknown }) => void,
  ) => Promise<{ value?: unknown; asOf?: unknown; error?: unknown }>;
  onSections?: (sections: PageSectionAnchor[]) => void;
  onSaveState?: (values: PageState) => void;
  onEscape?: () => void;
  comments?: PageFrameComments;
}) {
  const { open, dialog } = useExternalLinkOpener();
  const frameComments = usePageFrameComments(comments);
  const box = useRef<HTMLDivElement>(null);
  const [updated, setUpdated] = useState<{ live: boolean; count: number } | null>(null);
  const [drawnAt, setDrawnAt] = useState<CSSProperties | undefined>(undefined);
  const usedGesture = useRef<string | null>(null);
  const scrollablePreview = previewScrollTop !== undefined;
  const receive = useCallback(
    (data: unknown, answer: (message: object) => void, focused: boolean) => {
      if (!data || typeof data !== "object") return;
      frameComments.remember(answer);
      const message = data as {
        type?: unknown;
        height?: unknown;
        scrollHeight?: unknown;
        text?: unknown;
        gesture?: unknown;
      };
      if (message.type === "rakazo-page:height" && typeof message.height === "number") {
        const height = pageFrameHeight(message.height);
        if (interactive && box.current) {
          setDrawnAt({
            "--page-width": `${box.current.offsetWidth}px`,
            "--page-height": `${height}px`,
          } as CSSProperties);
        }
        frameComments.drew(document, answer);
        const scrollHeight = message.scrollHeight;
        onHeight?.(
          scrollablePreview &&
            typeof scrollHeight === "number" &&
            Number.isFinite(scrollHeight) &&
            scrollHeight >= 0
            ? pageFrameHeight(scrollHeight)
            : height,
        );
        return;
      }
      if (frameComments.take(data, interactive)) return;
      const changed = interactive ? pageDataChanged(data) : null;
      if (changed) {
        setUpdated((last) => ({ live: changed.live, count: (last?.count ?? 0) + 1 }));
        return;
      }
      const sections = onSections && pageReviewSections(data);
      if (sections) onSections(sections);
      const values = interactive && onSaveState ? pageStateRequest(data) : null;
      if (values) {
        onSaveState?.(values);
        return;
      }
      const source = interactive && onSource ? pageSourceRequest(data) : null;
      if (source) {
        // `push` carries the readings the host makes on the server's signals, to this page alone.
        const push = (result: { value?: unknown; asOf?: unknown; error?: unknown }) =>
          answer(pageSourceAnswer(source.id, result));
        void onSource?.(source.id, push).then(
          (result) => answer(pageSourceAnswer(source.id, result)),
          () => answer(pageSourceAnswer(source.id, null)),
        );
        return;
      }
      const { gesture } = message;
      const fresh =
        interactive && focused && typeof gesture === "string" && gesture !== usedGesture.current;
      const ask = interactive ? pageAskRequest(data) : null;
      if (ask && onAsk) {
        // A page waits on every question, so one it may not send is answered at once.
        if (!fresh) {
          answer(pageAskAnswer(ask.id, null));
          return;
        }
        usedGesture.current = gesture;
        void onAsk(ask.text).then((text) => answer(pageAskAnswer(ask.id, text)));
        return;
      }
      if (!fresh) return;
      const routineId = pageRoutineActionRequest(data);
      if (routineId && onRunRoutine) {
        usedGesture.current = gesture;
        onRunRoutine(routineId, (state, text) =>
          answer(pageActionState("routine", routineId, state, text)),
        );
        return;
      }
      const action = pageActionRequest(data);
      if (action && onRunAction) {
        usedGesture.current = gesture;
        onRunAction(action, (state, text) =>
          answer(pageActionState("action", action.id, state, text)),
        );
        return;
      }
      const copy = pageCopyRequest(data);
      const url = copy ? null : pageLinkRequest(data);
      const reply = !copy && !url && message.type === "rakazo-page:reply" && onReply;
      if (!copy && !url && !reply) return;
      usedGesture.current = gesture;
      if (copy) void writeClipboard(copy.text).then((ok) => answer(pageCopyResult(copy.id, ok)));
      else if (url) open(url);
      else if (reply) reply(message.text);
    },
    [
      interactive,
      frameComments,
      onAsk,
      document,
      onHeight,
      onReply,
      onRunRoutine,
      onRunAction,
      onSaveState,
      onSections,
      onSource,
      open,
      scrollablePreview,
    ],
  );
  return (
    <>
      <div
        ref={box}
        style={drawnAt}
        className={`relative h-full ${interactive ? "print:mx-auto print:h-(--page-height) print:w-(--page-width)" : ""}`}
      >
        <SandboxedHtmlViewer
          html={document}
          title={title}
          className="bg-transparent"
          previewScrollTop={previewScrollTop}
          onFrameMessage={receive}
          onEscape={interactive ? (comments?.on ? comments.onExit : onEscape) : undefined}
        />
        {comments?.overlay}
        <PageDataNote update={updated} />
      </div>
      {dialog}
    </>
  );
}
