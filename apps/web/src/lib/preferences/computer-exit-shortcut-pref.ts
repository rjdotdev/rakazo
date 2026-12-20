import { createStoredPreference } from "./stored-preference";

export type ComputerExitShortcut = "double_alt" | "double_ctrl" | "shift_escape";

export const COMPUTER_EXIT_SHORTCUT_STORAGE_KEY = "rakazo.computerExitShortcut";

export const COMPUTER_EXIT_SHORTCUTS: readonly ComputerExitShortcut[] = [
  "double_alt",
  "double_ctrl",
  "shift_escape",
];

export function parseComputerExitShortcut(
  raw: string | null | undefined,
): ComputerExitShortcut | null {
  const normalized = raw?.trim().toLowerCase();
  if (
    normalized === "double_alt" ||
    normalized === "double_ctrl" ||
    normalized === "shift_escape"
  ) {
    return normalized;
  }
  return null;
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
