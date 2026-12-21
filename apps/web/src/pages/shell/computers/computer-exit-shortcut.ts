import type { ComputerExitShortcut } from "@rakazo/core/computer-exit-matcher";
import { keyLabels } from "../../settings/PointShortcut";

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
