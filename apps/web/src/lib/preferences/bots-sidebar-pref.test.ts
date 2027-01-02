import { describe, expect, it, vi } from "vitest";
import {
  BOTS_SIDEBAR_DEFAULT_WIDTH,
  BOTS_SIDEBAR_MAX_WIDTH,
  BOTS_SIDEBAR_MIN_WIDTH,
  botsSidebarCollapsedStorageKey,
  botsSidebarWidthStorageKey,
  clampBotsSidebarWidth,
  maximumBotsSidebarWidth,
  readBotsSidebarCollapsed,
  readBotsSidebarWidth,
  writeBotsSidebarCollapsed,
  writeBotsSidebarWidth,
} from "./bots-sidebar-pref";

describe("bots sidebar collapse preference", () => {
  it("builds a per-user storage key", () => {
    expect(botsSidebarCollapsedStorageKey(null)).toBeNull();
    expect(botsSidebarCollapsedStorageKey("user-1")).toBe("rakazo:bots-sidebar-collapsed:user-1");
  });

  it("reads and writes collapsed state", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });
    expect(readBotsSidebarCollapsed("user-1")).toBe(false);
    writeBotsSidebarCollapsed("user-1", true);
    expect(readBotsSidebarCollapsed("user-1")).toBe(true);
    writeBotsSidebarCollapsed("user-1", false);
    expect(readBotsSidebarCollapsed("user-1")).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe("bots sidebar width preference", () => {
  it("raises a stored width below the minimum and ignores a missing or garbled one", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });
    try {
      const key = botsSidebarWidthStorageKey("user")!;
      expect(readBotsSidebarWidth("user")).toBe(BOTS_SIDEBAR_DEFAULT_WIDTH);
      store.set(key, String(BOTS_SIDEBAR_MIN_WIDTH - 1));
      expect(readBotsSidebarWidth("user")).toBe(BOTS_SIDEBAR_MIN_WIDTH);
      store.set(key, "garbage");
      expect(readBotsSidebarWidth("user")).toBe(BOTS_SIDEBAR_DEFAULT_WIDTH);
      store.set(key, "");
      expect(readBotsSidebarWidth("user")).toBe(BOTS_SIDEBAR_DEFAULT_WIDTH);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("remembers expanded widths independently for each user and clamps invalid limits", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });
    try {
      expect(readBotsSidebarWidth("first")).toBe(BOTS_SIDEBAR_DEFAULT_WIDTH);
      writeBotsSidebarWidth("first", BOTS_SIDEBAR_MAX_WIDTH - 1);
      expect(readBotsSidebarWidth("first")).toBe(BOTS_SIDEBAR_MAX_WIDTH - 1);
      expect(readBotsSidebarWidth("second")).toBe(BOTS_SIDEBAR_DEFAULT_WIDTH);
      writeBotsSidebarWidth("second", BOTS_SIDEBAR_MAX_WIDTH + 1);
      expect(readBotsSidebarWidth("second")).toBe(BOTS_SIDEBAR_MAX_WIDTH);
      store.set(botsSidebarWidthStorageKey("first")!, "NaN");
      expect(readBotsSidebarWidth("first")).toBe(BOTS_SIDEBAR_DEFAULT_WIDTH);
      const narrowViewport = BOTS_SIDEBAR_MAX_WIDTH + 1;
      const maximum = maximumBotsSidebarWidth(narrowViewport);
      expect(maximum).toBeLessThan(BOTS_SIDEBAR_MAX_WIDTH);
      expect(maximum).toBeGreaterThanOrEqual(BOTS_SIDEBAR_MIN_WIDTH);
      expect(clampBotsSidebarWidth(BOTS_SIDEBAR_MAX_WIDTH, maximum)).toBe(maximum);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("allows resizing without storage access", () => {
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("Storage unavailable");
      },
      setItem() {
        throw new Error("Storage unavailable");
      },
    });
    try {
      expect(readBotsSidebarWidth("user")).toBe(BOTS_SIDEBAR_DEFAULT_WIDTH);
      expect(() => writeBotsSidebarWidth("user", 400)).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
