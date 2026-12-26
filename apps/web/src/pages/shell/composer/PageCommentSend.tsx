import type { Ref } from "react";
import { useEffect, useImperativeHandle } from "react";
import { usePageCommentSend } from "./use-page-comment-send";

export type PageCommentSendHandle = Omit<ReturnType<typeof usePageCommentSend>, "asking">;

/** Beside a chat's composer once a page was opened; draws nothing. */
export function PageCommentSend({
  ref,
  onAsking,
  ...input
}: Parameters<typeof usePageCommentSend>[0] & {
  ref: Ref<PageCommentSendHandle>;
  /** The person is being asked to allow AI data sharing. */
  onAsking: (asking: boolean) => void;
}) {
  const { asking, ...send } = usePageCommentSend(input);
  useImperativeHandle(ref, () => send);
  useEffect(() => onAsking(asking), [onAsking, asking]);
  return null;
}
