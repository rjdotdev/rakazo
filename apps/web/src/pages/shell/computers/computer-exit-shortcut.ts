import type { ComputerExitShortcut } from "../../../lib/preferences/computer-exit-shortcut-pref";
import { keyLabels } from "../../settings/PointShortcut";
import { isComposingKey } from "../shell-shortcuts";

export const DOUBLE_TAP_EXIT_WINDOW_MS = 400;

export type ComputerExitKeyEvent = Pick<
  KeyboardEvent,
  | "key"
  | "ctrlKey"
  | "altKey"
  | "shiftKey"
  | "metaKey"
  | "repeat"
  | "defaultPrevented"
  | "isComposing"
  | "keyCode"
>;

export function computerExitShortcutKeys(
  shortcut: ComputerExitShortcut,
  apple: boolean,
): readonly [string, string] {
  if (shortcut === "double_alt") {
    const [key] = keyLabels("Alt", apple);
    return [key ?? "Alt", key ?? "Alt"];
  }
  if (shortcut === "double_ctrl") {
    const [key] = keyLabels("Control", apple);
    return [key ?? "Ctrl", key ?? "Ctrl"];
  }
  const [shift, esc] = keyLabels("Shift+Esc", apple);
  return [shift ?? "Shift", esc ?? "Esc"];
}

function targetModifierKey(shortcut: ComputerExitShortcut): "Alt" | "Control" | null {
  if (shortcut === "double_alt") return "Alt";
  if (shortcut === "double_ctrl") return "Control";
  return null;
}

function hasOtherModifier(event: ComputerExitKeyEvent, target: "Alt" | "Control"): boolean {
  return target === "Alt"
    ? event.ctrlKey || event.shiftKey || event.metaKey
    : event.altKey || event.shiftKey || event.metaKey;
}

function isWithinWindow(startAt: number, now: number): boolean {
  return now >= startAt && now - startAt <= DOUBLE_TAP_EXIT_WINDOW_MS;
}

export function isShiftEscapeExitChord(
  event: ComputerExitKeyEvent,
  shortcut: ComputerExitShortcut,
): boolean {
  return (
    shortcut === "shift_escape" &&
    !event.repeat &&
    !event.defaultPrevented &&
    !isComposingKey(event as KeyboardEvent) &&
    event.key === "Escape" &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey
  );
}

export function createComputerExitMatcher(shortcut: ComputerExitShortcut) {
  let pendingDownAt: number | null = null;
  let lastTapDownAt: number | null = null;

  function reset() {
    pendingDownAt = null;
    lastTapDownAt = null;
  }

  function handleKeyDown(event: ComputerExitKeyEvent, now = Date.now()): boolean {
    if (event.defaultPrevented || isComposingKey(event as KeyboardEvent)) {
      reset();
      return false;
    }
    const target = targetModifierKey(shortcut);
    if (!target) {
      return isShiftEscapeExitChord(event, shortcut);
    }
    if (event.key !== target || hasOtherModifier(event, target)) {
      reset();
      return false;
    }
    if (event.repeat) return false;
    if (lastTapDownAt !== null && isWithinWindow(lastTapDownAt, now)) {
      reset();
      return true;
    }
    lastTapDownAt = null;
    pendingDownAt = now;
    return false;
  }

  function handleKeyUp(event: ComputerExitKeyEvent, now = Date.now()) {
    const target = targetModifierKey(shortcut);
    if (!target || event.key !== target) return;
    if (isComposingKey(event as KeyboardEvent) || hasOtherModifier(event, target)) {
      reset();
      return;
    }
    if (pendingDownAt !== null && isWithinWindow(pendingDownAt, now)) {
      lastTapDownAt = pendingDownAt;
      pendingDownAt = null;
      return;
    }
    reset();
  }

  return { handleKeyDown, handleKeyUp, reset };
}
