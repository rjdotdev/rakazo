export const DOUBLE_TAP_EXIT_WINDOW_MS: 400;

export const COMPUTER_EXIT_SHORTCUTS: readonly ["double_alt", "double_ctrl", "shift_escape"];

export type ComputerExitShortcut = (typeof COMPUTER_EXIT_SHORTCUTS)[number];

export type ComputerExitKeyEvent = {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  keyCode?: number;
};

export function isShiftEscapeExitChord(
  event: ComputerExitKeyEvent,
  shortcut: ComputerExitShortcut,
): boolean;

export function createComputerExitMatcher(shortcut: ComputerExitShortcut): {
  handleKeyDown: (event: ComputerExitKeyEvent, now?: number) => boolean;
  handleKeyUp: (event: ComputerExitKeyEvent, now?: number) => void;
  reset: () => void;
};
