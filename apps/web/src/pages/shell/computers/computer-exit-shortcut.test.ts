import { describe, expect, it } from "vitest";
import type { ComputerExitKeyEvent } from "./computer-exit-shortcut";
import {
  computerExitShortcutKeys,
  createComputerExitMatcher,
  DOUBLE_TAP_EXIT_WINDOW_MS,
} from "./computer-exit-shortcut";

function keyEvent(
  key: string,
  overrides: Partial<ComputerExitKeyEvent> = {},
): ComputerExitKeyEvent {
  return {
    key,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 0,
    ...overrides,
  };
}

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

describe("createComputerExitMatcher", () => {
  it("matches a double-tap within the timing window and ignores slower taps", () => {
    const matcher = createComputerExitMatcher("double_alt");
    expect(matcher.handleKeyDown(keyEvent("Alt", { altKey: true }), 0)).toBe(false);
    matcher.handleKeyUp(keyEvent("Alt"), 60);
    expect(
      matcher.handleKeyDown(keyEvent("Alt", { altKey: true }), DOUBLE_TAP_EXIT_WINDOW_MS),
    ).toBe(true);

    // After a match, the next tap starts fresh.
    matcher.handleKeyUp(keyEvent("Alt"), DOUBLE_TAP_EXIT_WINDOW_MS + 50);
    expect(
      matcher.handleKeyDown(keyEvent("Alt", { altKey: true }), DOUBLE_TAP_EXIT_WINDOW_MS + 100),
    ).toBe(false);
    matcher.handleKeyUp(keyEvent("Alt"), DOUBLE_TAP_EXIT_WINDOW_MS + 140);
    expect(
      matcher.handleKeyDown(keyEvent("Alt", { altKey: true }), DOUBLE_TAP_EXIT_WINDOW_MS * 2 + 101),
    ).toBe(false);
  });

  it("rejects a long hold followed by a quick tap", () => {
    const matcher = createComputerExitMatcher("double_ctrl");
    expect(matcher.handleKeyDown(keyEvent("Control", { ctrlKey: true }), 0)).toBe(false);
    matcher.handleKeyUp(keyEvent("Control"), DOUBLE_TAP_EXIT_WINDOW_MS + 1);
    expect(
      matcher.handleKeyDown(keyEvent("Control", { ctrlKey: true }), DOUBLE_TAP_EXIT_WINDOW_MS + 40),
    ).toBe(false);
  });

  it("ignores wrong modifiers, extra modifiers, and auto-repeat", () => {
    const matcher = createComputerExitMatcher("double_alt");
    expect(matcher.handleKeyDown(keyEvent("Control", { ctrlKey: true }), 0)).toBe(false);
    matcher.handleKeyUp(keyEvent("Control"), 40);
    expect(matcher.handleKeyDown(keyEvent("Control", { ctrlKey: true }), 120)).toBe(false);
    matcher.handleKeyUp(keyEvent("Control"), 160);

    expect(matcher.handleKeyDown(keyEvent("Alt", { altKey: true, shiftKey: true }), 200)).toBe(
      false,
    );
    matcher.handleKeyUp(keyEvent("Alt", { shiftKey: true }), 240);
    expect(matcher.handleKeyDown(keyEvent("Alt", { altKey: true }), 280)).toBe(false);
    expect(matcher.handleKeyDown(keyEvent("Alt", { altKey: true, repeat: true }), 320)).toBe(false);
  });

  it("cancels a pending double-tap when another key is pressed", () => {
    const matcher = createComputerExitMatcher("double_alt");
    expect(matcher.handleKeyDown(keyEvent("Alt", { altKey: true }), 0)).toBe(false);
    expect(matcher.handleKeyDown(keyEvent("Tab", { altKey: true }), 40)).toBe(false);
    matcher.handleKeyUp(keyEvent("Tab"), 80);
    matcher.handleKeyUp(keyEvent("Alt"), 100);
    expect(matcher.handleKeyDown(keyEvent("Alt", { altKey: true }), 180)).toBe(false);

    // Intervening key after a completed tap also cancels.
    matcher.handleKeyUp(keyEvent("Alt"), 220);
    expect(matcher.handleKeyDown(keyEvent("a"), 260)).toBe(false);
    expect(matcher.handleKeyDown(keyEvent("Alt", { altKey: true }), 300)).toBe(false);
  });

  it("matches Shift+Escape cleanly without matching plain Escape or extra modifiers", () => {
    const matcher = createComputerExitMatcher("shift_escape");
    expect(matcher.handleKeyDown(keyEvent("Escape"), 0)).toBe(false);
    expect(matcher.handleKeyDown(keyEvent("Escape", { shiftKey: true, ctrlKey: true }), 10)).toBe(
      false,
    );
    expect(matcher.handleKeyDown(keyEvent("Escape", { shiftKey: true, repeat: true }), 20)).toBe(
      false,
    );
    expect(
      matcher.handleKeyDown(keyEvent("Escape", { shiftKey: true, isComposing: true }), 30),
    ).toBe(false);
    expect(
      matcher.handleKeyDown(keyEvent("Escape", { shiftKey: true, defaultPrevented: true }), 40),
    ).toBe(false);
    expect(matcher.handleKeyDown(keyEvent("Escape", { shiftKey: true }), 50)).toBe(true);
  });

  it("ignores IME composition and clears state on reset", () => {
    const matcher = createComputerExitMatcher("double_ctrl");
    expect(matcher.handleKeyDown(keyEvent("Control", { ctrlKey: true }), 0)).toBe(false);
    matcher.handleKeyUp(keyEvent("Control"), 40);
    expect(matcher.handleKeyDown(keyEvent("Control", { ctrlKey: true, keyCode: 229 }), 100)).toBe(
      false,
    );
    expect(matcher.handleKeyDown(keyEvent("Control", { ctrlKey: true }), 150)).toBe(false);
    matcher.handleKeyUp(keyEvent("Control"), 190);
    matcher.reset();
    expect(matcher.handleKeyDown(keyEvent("Control", { ctrlKey: true }), 230)).toBe(false);
  });
});
