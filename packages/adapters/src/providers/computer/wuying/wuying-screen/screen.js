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
  /* rakazo:exit-matcher */
  let exitMatcher = null;
  const EXIT_SHORTCUTS = new Set(COMPUTER_EXIT_SHORTCUTS);
  const postExit = (event) => {
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
    report("exit");
  };
  window.addEventListener(
    "keydown",
    (event) => {
      if (exitMatcher?.handleKeyDown(event, Date.now())) postExit(event);
    },
    true,
  );
  window.addEventListener(
    "keyup",
    (event) => {
      exitMatcher?.handleKeyUp(event, Date.now());
    },
    true,
  );
  window.addEventListener("blur", () => {
    exitMatcher?.reset();
  });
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
        exitMatcher = next ? createComputerExitMatcher(next) : null;
      }
    }
  });
  window.addEventListener("pagehide", () => session.stop());
  session.start();
})();
