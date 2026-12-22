import type { ComputerExitShortcut } from "@rakazo/core/computer-exit-matcher";
import { COMPUTER_EXIT_SHORTCUTS } from "@rakazo/core/computer-exit-matcher";
import { createStoredPreference } from "./stored-preference";

export { COMPUTER_EXIT_SHORTCUTS, type ComputerExitShortcut };

export const COMPUTER_EXIT_SHORTCUT_STORAGE_KEY = "rakazo.computerExitShortcut";

export function parseComputerExitShortcut(
  raw: string | null | undefined,
): ComputerExitShortcut | null {
  const normalized = raw?.trim().toLowerCase();
  return COMPUTER_EXIT_SHORTCUTS.find((shortcut) => shortcut === normalized) ?? null;
}

export function defaultComputerExitShortcut(apple: boolean): ComputerExitShortcut {
  return apple ? "double_alt" : "double_ctrl";
}

export function resolveComputerExitShortcut(
  saved: ComputerExitShortcut | null | undefined,
  apple: boolean,
): ComputerExitShortcut {
  return saved ?? defaultComputerExitShortcut(apple);
}

/** Stored override for exiting fullscreen computer view; null defers to the platform default. */
export const computerExitShortcutPreference = createStoredPreference<ComputerExitShortcut | null>({
  key: COMPUTER_EXIT_SHORTCUT_STORAGE_KEY,
  parse: parseComputerExitShortcut,
  serialize: (value) => value,
});
