import type { ComposerMentionRange } from "@rakazo/core";
import type { RefObject } from "react";
import { useEffect } from "react";
import type { TextInputInstance } from "react-native";
import { Platform } from "react-native";

/**
 * Shows the caret's line again once an expanded text field shrinks. iOS keeps the scroll position,
 * which can leave the caret out of view, and setting the selection scrolls to it. Android already
 * does that whenever the field is measured.
 */
export function useCaretInView(
  expanded: boolean,
  input: RefObject<TextInputInstance | null>,
  selection: RefObject<ComposerMentionRange>,
) {
  useEffect(() => {
    if (!expanded || Platform.OS !== "ios") return;
    return () => input.current?.setSelection(selection.current.start, selection.current.end);
  }, [expanded]);
}
