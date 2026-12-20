import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COMPUTER_EXIT_SHORTCUT_STORAGE_KEY,
  defaultComputerExitShortcut,
  parseComputerExitShortcut,
  resolveComputerExitShortcut,
} from "./computer-exit-shortcut-pref";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function loadPreference() {
  return (await import("./computer-exit-shortcut-pref")).computerExitShortcutPreference;
}

describe("computer exit shortcut preference", () => {
  it("parses supported values and returns null for missing or invalid input", () => {
    expect(parseComputerExitShortcut(null)).toBeNull();
    expect(parseComputerExitShortcut("")).toBeNull();
    expect(parseComputerExitShortcut("escape")).toBeNull();
    expect(parseComputerExitShortcut("DOUBLE_ALT")).toBe("double_alt");
    expect(parseComputerExitShortcut(" double_ctrl ")).toBe("double_ctrl");
    expect(parseComputerExitShortcut("shift_escape")).toBe("shift_escape");
  });

  it("picks a platform default when nothing is saved", () => {
    expect(defaultComputerExitShortcut(true)).toBe("double_alt");
    expect(defaultComputerExitShortcut(false)).toBe("double_ctrl");
    expect(resolveComputerExitShortcut(null, true)).toBe("double_alt");
    expect(resolveComputerExitShortcut(null, false)).toBe("double_ctrl");
    expect(resolveComputerExitShortcut("shift_escape", true)).toBe("shift_escape");
    expect(resolveComputerExitShortcut("shift_escape", false)).toBe("shift_escape");
  });

  it("persists overrides and falls back cleanly when storage is unavailable", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });

    const pref = await loadPreference();
    expect(pref.get()).toBeNull();
    pref.set("shift_escape");
    expect(store.get(COMPUTER_EXIT_SHORTCUT_STORAGE_KEY)).toBe("shift_escape");
    expect(pref.get()).toBe("shift_escape");
    pref.set(null);
    expect(store.has(COMPUTER_EXIT_SHORTCUT_STORAGE_KEY)).toBe(false);
    expect(pref.get()).toBeNull();

    vi.resetModules();
    vi.stubGlobal("localStorage", undefined);
    expect((await loadPreference()).get()).toBeNull();
  });
});
