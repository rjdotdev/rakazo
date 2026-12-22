/**
 * Dependency-free fullscreen computer exit shortcut matcher shared by the web app and the
 * sandboxed remote screen frames.
 */
export const DOUBLE_TAP_EXIT_WINDOW_MS = 400;

export const COMPUTER_EXIT_SHORTCUTS = ["double_alt", "double_ctrl", "shift_escape"];

function isComposing(event) {
  // The legacy IME key code also covers composition-boundary keydowns.
  return Boolean(event.isComposing || event.keyCode === 229);
}

function targetModifierKey(shortcut) {
  if (shortcut === "double_alt") return "Alt";
  if (shortcut === "double_ctrl") return "Control";
  return null;
}

function hasOtherModifier(event, target) {
  return target === "Alt"
    ? Boolean(event.ctrlKey || event.shiftKey || event.metaKey)
    : Boolean(event.altKey || event.shiftKey || event.metaKey);
}

function isWithinWindow(startAt, now) {
  return now >= startAt && now - startAt <= DOUBLE_TAP_EXIT_WINDOW_MS;
}

export function isShiftEscapeExitChord(event, shortcut) {
  return (
    shortcut === "shift_escape" &&
    !event.repeat &&
    !event.defaultPrevented &&
    !isComposing(event) &&
    event.key === "Escape" &&
    Boolean(event.shiftKey) &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey
  );
}

export function createComputerExitMatcher(shortcut) {
  let pendingDownAt = null;
  let lastTapDownAt = null;
  const target = targetModifierKey(shortcut);

  function reset() {
    pendingDownAt = null;
    lastTapDownAt = null;
  }

  function handleKeyDown(event, now = Date.now()) {
    if (event.defaultPrevented || isComposing(event)) {
      reset();
      return false;
    }
    if (!target) {
      return isShiftEscapeExitChord(event, shortcut);
    }
    if (event.key !== target || hasOtherModifier(event, target) || event.repeat) {
      reset();
      return false;
    }
    if (lastTapDownAt !== null && isWithinWindow(lastTapDownAt, now)) {
      reset();
      return true;
    }
    lastTapDownAt = null;
    pendingDownAt = now;
    return false;
  }

  function handleKeyUp(event, now = Date.now()) {
    if (!target || event.key !== target) return;
    if (isComposing(event) || hasOtherModifier(event, target)) {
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
