import { describe, expect, it } from "vitest";
import { computerExitShortcutKeys } from "./computer-exit-shortcut";

describe("computerExitShortcutKeys", () => {
  it("formats platform-aware keycaps", () => {
    expect(computerExitShortcutKeys("double_alt", true)).toEqual(["⌥", "⌥"]);
    expect(computerExitShortcutKeys("double_alt", false)).toEqual(["Alt", "Alt"]);
    expect(computerExitShortcutKeys("double_ctrl", true)).toEqual(["⌃", "⌃"]);
    expect(computerExitShortcutKeys("double_ctrl", false)).toEqual(["Ctrl", "Ctrl"]);
    expect(computerExitShortcutKeys("shift_escape", true)).toEqual(["⇧", "Esc"]);
    expect(computerExitShortcutKeys("shift_escape", false)).toEqual(["Shift", "Esc"]);
  });
});
