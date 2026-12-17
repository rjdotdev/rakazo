import { canDoubleTapReact, createDoubleTapDetector } from "@rakazo/chat-ui/double-tap-like";
import type { MessageReaction, ThreadMessage } from "@rakazo/contracts";
import { canReactToThreadMessage } from "@rakazo/contracts";
import type { TouchEvent } from "react";
import { useMemo, useRef } from "react";
import { isPendingSendMessage } from "../../../lib/composer/pending-send";
import { ownsTouch } from "./use-reply-swipe";

const LIKE: MessageReaction = "👍";

const touchPoint = (touch: { pageX: number; pageY: number }, event: TouchEvent) => ({
  x: touch.pageX,
  y: touch.pageY,
  time: event.timeStamp,
});

export function useDoubleTapLike(
  hasLike: (message: ThreadMessage) => boolean,
  onReact: (message: ThreadMessage, reaction: MessageReaction) => Promise<boolean>,
  waitingRunIds: ReadonlySet<string>,
) {
  const detector = useMemo(createDoubleTapDetector, []);
  const touched = useRef<string>(undefined);
  const sent = useRef(new Set<string>());
  return (message: ThreadMessage) => {
    if (hasLike(message)) sent.current.delete(message.id);
    if (
      isPendingSendMessage(message) ||
      !canDoubleTapReact(
        canReactToThreadMessage(message),
        message.blocks,
        Boolean(message.runId && waitingRunIds.has(message.runId)),
      )
    )
      return;
    return {
      onTouchStart(event: TouchEvent<HTMLDivElement>) {
        const touch = event.touches[0];
        if (
          event.touches.length !== 1 ||
          !touch ||
          !(event.target instanceof Element) ||
          !event.target.closest("[data-message-surface]") ||
          ownsTouch(event.target, event.currentTarget)
        ) {
          detector.cancel();
          return;
        }
        if (touched.current !== message.id) detector.cancel();
        touched.current = message.id;
        detector.start(touchPoint(touch, event));
      },
      onTouchMove(event: TouchEvent<HTMLDivElement>) {
        const touch = event.touches[0];
        if (!touch || event.touches.length !== 1) detector.cancel();
        else detector.move(touchPoint(touch, event));
      },
      onTouchCancel: detector.cancel,
      onTouchEnd(event: TouchEvent<HTMLDivElement>) {
        const touch = event.changedTouches[0];
        if (
          !touch ||
          !detector.end(touchPoint(touch, event)) ||
          hasLike(message) ||
          sent.current.has(message.id)
        )
          return;
        sent.current.add(message.id);
        void onReact(message, LIKE).then((success) => {
          if (!success) sent.current.delete(message.id);
        });
      },
    };
  };
}
