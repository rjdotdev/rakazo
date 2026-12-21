import {
  COMPUTER_SCREEN_PATH,
  COMPUTER_SCREEN_PREFIX,
  contentSecurityPolicyFor as selectPolicy,
} from "@rakazo/contracts/content-security-policy";
import { describe, expect, it, vi } from "vitest";
import { wuyingScreenAssets } from "./wuying-screen-assets.js";
import { wuyingScreenPolicy } from "./wuying-screen-policy.js";

const contentSecurityPolicyFor = (pathname: string) =>
  selectPolicy(pathname, undefined, wuyingScreenPolicy);
function directives(policy: string) {
  return new Map(
    policy.split(";").map((part) => {
      const [name = "", ...sources] = part.trim().split(/\s+/);
      return [name, sources] as const;
    }),
  );
}

describe("Wuying screen policy", () => {
  it("isolates Wuying documents without widening the app policy", () => {
    const screen = directives(contentSecurityPolicyFor(COMPUTER_SCREEN_PATH)!);
    expect(screen.get("sandbox")).toEqual(["allow-scripts", "allow-pointer-lock"]);
    expect(screen.get("frame-ancestors")).toEqual(["'self'"]);
    expect(screen.get("connect-src")).not.toContain("'self'");
    expect(screen.get("script-src")).not.toContain("'unsafe-eval'");
    expect(screen.get("script-src")).toContain("'wasm-unsafe-eval'");
    expect(screen.get("script-src")).not.toContain(
      "https://o.alicdn.com/aliyun-ecs/eds-cdn/paho-mqtt/mqttws31.min.js",
    );
    expect(screen.get("connect-src")).not.toContain("data:");
    expect(screen.get("connect-src")?.some((source) => source.endsWith(":*"))).toBe(false);
    expect(screen.get("script-src")).not.toContain("data:");
    const nested = directives(contentSecurityPolicyFor("/computer-screen/sdk/ASP/container.html")!);
    expect(nested.get("sandbox")).toEqual(screen.get("sandbox"));
    expect(nested.get("script-src")).toContain(
      "https://o.alicdn.com/aliyun-ecs/eds-cdn/paho-mqtt/mqttws31.min.js",
    );
    expect(nested.get("connect-src")).toEqual([
      ...screen.get("connect-src")!,
      "wss://*.wuying.aliyuncs.com:*",
      "data:",
    ]);
    expect(nested.get("frame-ancestors")).toBeUndefined();
    for (const path of [
      "/computer-screen/",
      "/computer-screen/screen.js",
      "/computer-screen/storage.js",
      "/computer-screen/other.html",
      "/computer-screen/sdk/ASP/container.html/",
      "/computer-screen/sdk/ASP/container.html.extra",
    ]) {
      const restricted = directives(contentSecurityPolicyFor(path)!);
      expect(restricted.get("frame-ancestors")).toEqual(["'self'"]);
      expect(restricted.get("sandbox")).toEqual(screen.get("sandbox"));
      expect(restricted.get("connect-src")).toEqual(screen.get("connect-src"));
    }
    expect(contentSecurityPolicyFor("/chat")).toBe(selectPolicy("/chat"));
  });

  it("wires the shared exit matcher into the served screen.js asset", () => {
    const posted: unknown[] = [];
    const listeners: Record<string, (event: unknown) => void> = {};
    const parent = { postMessage: (data: unknown) => posted.push(data) };
    const win = {
      location: { hash: "#desktop_id=d1&auth_code=a1&view_only=false" },
      parent,
      Wuying: {
        WebSDK: {
          createSession: () => ({ addHandle() {}, start() {}, stop() {}, enableInput() {} }),
        },
      },
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        listeners[type] = listener;
      },
    };
    const doc = { getElementById: () => null };
    const source = wuyingScreenAssets[`${COMPUTER_SCREEN_PREFIX}screen.js`]!.source;
    new Function("window", "document", "setTimeout", source)(win, doc, () => 0);

    const message = listeners.message!;
    const exits = () =>
      posted.filter((m) => (m as { rakazoScreen?: string }).rakazoScreen === "exit").length;
    const key = (type: "keydown" | "keyup", at: number, init: Record<string, unknown>) => {
      nowSpy.mockReturnValue(at);
      listeners[type]?.({ preventDefault() {}, stopImmediatePropagation() {}, ...init });
    };
    const nowSpy = vi.spyOn(Date, "now");
    try {
      // Untrusted source, invalid value, and multi-key payload are rejected.
      message({ source: {}, data: { rakazoScreenExitShortcut: "shift_escape" } });
      message({ source: parent, data: { rakazoScreenExitShortcut: "escape" } });
      message({ source: parent, data: { rakazoScreenExitShortcut: "shift_escape", extra: 1 } });
      key("keydown", 0, { key: "Escape", shiftKey: true });
      expect(exits()).toBe(0);

      // Repeat, extra key, IME, and blur all cancel double-tap; clean double-tap exits once.
      message({ source: parent, data: { rakazoScreenExitShortcut: "double_ctrl" } });
      key("keydown", 0, { key: "Control", ctrlKey: true });
      key("keydown", 100, { key: "Control", ctrlKey: true, repeat: true });
      key("keyup", 120, { key: "Control" });
      key("keydown", 180, { key: "Control", ctrlKey: true });
      key("keyup", 220, { key: "Control" });
      key("keydown", 250, { key: "a" });
      key("keydown", 280, { key: "Control", ctrlKey: true });
      key("keyup", 320, { key: "Control" });
      key("keydown", 350, { key: "Control", ctrlKey: true, keyCode: 229 });
      key("keydown", 380, { key: "Control", ctrlKey: true });
      key("keyup", 410, { key: "Control" });
      listeners.blur?.({});
      key("keydown", 440, { key: "Control", ctrlKey: true });
      expect(exits()).toBe(0);
      key("keyup", 480, { key: "Control" });
      key("keydown", 540, { key: "Control", ctrlKey: true });
      expect(exits()).toBe(1);

      message({ source: parent, data: { rakazoScreenExitShortcut: "shift_escape" } });
      key("keydown", 600, { key: "Escape", shiftKey: true });
      expect(exits()).toBe(2);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
