// Draws a Wuying cloud desktop with the Wuying Web SDK and reports its state to the app the way
// the /novnc screen pages do, through { rakazoScreen } messages to the parent frame.
(() => {
  const params = new URLSearchParams(window.location.hash.slice(1));
  // Opaque frames cannot rewrite a URL with history.replaceState. The fragment is never sent
  // in HTTP requests or Referer headers.

  const report = (state) => window.parent.postMessage({ rakazoScreen: state }, "*");

  const desktopId = params.get("desktop_id");
  const regionId = params.get("region_id") || "cn-hangzhou";
  const authCode = params.get("auth_code");
  const viewOnly = params.get("view_only") !== "false";
  if (!desktopId || !authCode || !window.Wuying?.WebSDK) {
    report("failed");
    return;
  }

  report("connecting");
  // The SDK can stall before connecting without reporting anything.
  let connected = false;
  setTimeout(() => {
    if (!connected) report("failed");
  }, 60_000);
  const session = window.Wuying.WebSDK.createSession("rakazo-desktop", {
    iframeId: "session",
    openType: "inline",
    resourceType: "local",
    logDisabled: true,
    connectType: "desktop",
    regionId,
    userInfo: { authCode },
    desktopInfo: { desktopId, loginRegionId: regionId },
  });
  session.addHandle("onConnected", () => {
    // Only the user holding control may type into the desktop; everyone else watches.
    session.enableInput(!viewOnly);
    connected = true;
    report("connected");
  });
  session.addHandle("onDisConnected", () => report("disconnected"));
  session.addHandle("getConnectionTicketInfo", (data) => {
    if (data?.status === "error") report("failed");
  });
  session.addHandle("onError", () => report("failed"));
  let exitShortcut = null;
  let pendingDownAt = null;
  let lastTapDownAt = null;
  const EXIT_WINDOW_MS = 400;
  const EXIT_SHORTCUTS = new Set(["double_alt", "double_ctrl", "shift_escape"]);
  const resetExit = () => {
    pendingDownAt = null;
    lastTapDownAt = null;
  };
  const exitTarget = () =>
    exitShortcut === "double_alt" ? "Alt" : exitShortcut === "double_ctrl" ? "Control" : null;
  const hasOtherExitMod = (event, target) =>
    target === "Alt"
      ? Boolean(event.ctrlKey || event.shiftKey || event.metaKey)
      : Boolean(event.altKey || event.shiftKey || event.metaKey);
  const withinExitWindow = (start, now) => now >= start && now - start <= EXIT_WINDOW_MS;
  const postExit = (event) => {
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
    report("exit");
  };
  window.addEventListener(
    "keydown",
    (event) => {
      if (!exitShortcut) return;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) {
        resetExit();
        return;
      }
      const now = Date.now();
      const target = exitTarget();
      if (!target) {
        if (
          !event.repeat &&
          event.key === "Escape" &&
          event.shiftKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.metaKey
        ) {
          postExit(event);
        }
        return;
      }
      if (event.key !== target || hasOtherExitMod(event, target)) {
        resetExit();
        return;
      }
      if (event.repeat) return;
      if (lastTapDownAt !== null && withinExitWindow(lastTapDownAt, now)) {
        resetExit();
        postExit(event);
        return;
      }
      lastTapDownAt = null;
      pendingDownAt = now;
    },
    true,
  );
  window.addEventListener(
    "keyup",
    (event) => {
      const target = exitTarget();
      if (!target || event.key !== target) return;
      if (event.isComposing || event.keyCode === 229 || hasOtherExitMod(event, target)) {
        resetExit();
        return;
      }
      if (pendingDownAt !== null && withinExitWindow(pendingDownAt, Date.now())) {
        lastTapDownAt = pendingDownAt;
        pendingDownAt = null;
      } else {
        resetExit();
      }
    },
    true,
  );
  window.addEventListener("blur", resetExit);
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (
      event.source !== window.parent ||
      !data ||
      typeof data !== "object" ||
      Object.keys(data).length !== 1
    ) {
      return;
    }
    if (data.rakazoScreenFocus === true) {
      document.getElementById("session")?.focus();
      return;
    }
    if ("rakazoScreenExitShortcut" in data) {
      const next = data.rakazoScreenExitShortcut;
      if (next === null || EXIT_SHORTCUTS.has(next)) {
        exitShortcut = next;
        resetExit();
      }
    }
  });
  window.addEventListener("pagehide", () => session.stop());
  session.start();
})();
