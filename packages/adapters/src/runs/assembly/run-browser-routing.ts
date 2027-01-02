import type { AdapterContext, ComputerRef } from "@rakazo/adapter-kit";
import type { ComputerMode } from "@rakazo/contracts";
import { ClientError, deadlineSignal, withAbort } from "@rakazo/core";
import { runAsSystem, runAsSystemInTransaction } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import {
  BROWSER_EGRESS_RUN_TRIGGERS,
  browserEgressApproval,
  browserEgressBotScope,
  browserEgressDeviceScope,
  browserEgressProxyRecord,
  lockBrowserEgressPairing,
  matchesBrowserEgressApproval,
  matchesBrowserEgressProxy,
} from "../../computers/browser-egress-access.js";
import type { RunHold } from "../lifecycle/run-attempt.js";
import type { RunRecords } from "./run-assembly-records.js";
import { computerNeedsRecovery } from "./run-computer.js";

const BROWSER_EGRESS_CLEANUP_TIMEOUT_MS = 60_000;

export class BrowserEgressUnavailableError extends ClientError {
  constructor(cause?: unknown, route: "desktop" | "proxy" = "desktop") {
    super(
      "SERVICE_UNAVAILABLE",
      cause === undefined
        ? route === "proxy"
          ? "The configured browser proxy is unavailable for this run. Check your proxy settings or select Use cloud only in Browser routing."
          : "The paired computer is unavailable for this run’s browser route. Reconnect it or select Use cloud only in Browser routing."
        : "The bot’s computer could not set up browser routing. Try again or select Use cloud only in Browser routing.",
      undefined,
      { cause },
    );
  }
}

export function runBrowserRouting(
  hold: RunHold,
  { bot, nonOwnerChatRun }: RunRecords,
  context: AdapterContext,
  computerMode: ComputerMode,
) {
  const { deps, run, runId, fence, workerId } = hold;
  const desktopSetting = browserEgressApproval(bot.browserEgress);
  const proxySetting = browserEgressProxyRecord(bot.browserEgress);
  const usedDesktop = run.browserEgressRoute === "desktop";
  const usedProxy = run.browserEgressRoute === "proxy";
  const usedDefaultRoute =
    run.browserEgressRoute === "default" || run.browserEgressRoute === "cloud";
  const interruptedSetup = run.browserEgressRoute === "installing";
  const botScope = browserEgressBotScope(run.userId);
  const eligible =
    deps.browserEgress !== undefined &&
    run.userId === bot.userId &&
    !nonOwnerChatRun &&
    computerMode === "dedicated" &&
    BROWSER_EGRESS_RUN_TRIGGERS.includes(run.trigger);
  const requestedDesktop = Boolean(
    desktopSetting &&
      eligible &&
      !usedDefaultRoute &&
      !usedProxy &&
      (!usedDesktop || desktopSetting.deviceId === run.browserEgressDeviceId),
  );
  const requestedProxy = Boolean(proxySetting && eligible && !usedDefaultRoute && !usedDesktop);
  const requested = requestedDesktop || requestedProxy;
  const initialSetting = requestedDesktop ? desktopSetting : requestedProxy ? proxySetting : null;
  // Read desktop availability when the run starts, even if the bot opens Chrome later.
  const planned =
    requested &&
    initialSetting &&
    deps.browserEgress &&
    bestEffort(
      "select the route for the bot browser",
      deps.browserEgress({ run, fence, setting: initialSetting, signal: context.signal }),
    );

  return async (computer: ComputerRef) => {
    const lease = {
      id: runId,
      status: "running",
      leaseOwner: workerId,
      leaseFence: fence,
    } as const;
    if (!requested && !usedDesktop && !usedProxy && !interruptedSetup) {
      if (eligible && !usedDefaultRoute) {
        context.signal.throwIfAborted();
        await deps.prisma.run.updateMany({ where: lease, data: { browserEgressRoute: "default" } });
      }
      return;
    }
    let route = await planned;
    context.signal.throwIfAborted();
    const approvalRow =
      route || usedDesktop || usedProxy
        ? await runAsSystem("check browser routing before setup", () =>
            deps.prisma.bot.findFirst({
              where: { id: run.botId, ...botScope },
              select: { browserEgress: true },
            }),
          )
        : null;
    const approval = approvalRow?.browserEgress;
    let currentDesktop = browserEgressApproval(approval);
    const currentProxy = browserEgressProxyRecord(approval);
    if (currentDesktop) {
      const { deviceId } = currentDesktop;
      const paired = await runAsSystem("check the run's desktop pairing", () =>
        deps.prisma.userDevice.findFirst({
          where: browserEgressDeviceScope(deviceId, run.userId),
          select: { id: true },
        }),
      );
      if (!paired) currentDesktop = null;
    }
    context.signal.throwIfAborted();

    let selectedDesktop = desktopSetting;
    let selectedProxy = proxySetting;
    if (
      usedDesktop &&
      requestedDesktop &&
      currentDesktop &&
      currentDesktop.deviceId === run.browserEgressDeviceId &&
      currentDesktop.revision !== desktopSetting?.revision &&
      deps.browserEgress
    ) {
      selectedDesktop = currentDesktop;
      route = await bestEffort(
        "refresh the browser route after an approval edit",
        deps.browserEgress({ run, fence, setting: currentDesktop, signal: context.signal }),
      );
      context.signal.throwIfAborted();
    } else if (
      usedProxy &&
      requestedProxy &&
      currentProxy &&
      currentProxy.revision !== proxySetting?.revision &&
      deps.browserEgress
    ) {
      selectedProxy = currentProxy;
      route = await bestEffort(
        "refresh the browser route after a proxy edit",
        deps.browserEgress({ run, fence, setting: currentProxy, signal: context.signal }),
      );
      context.signal.throwIfAborted();
    }

    const approvedDesktop = Boolean(
      route &&
        selectedDesktop &&
        !usedProxy &&
        matchesBrowserEgressApproval(currentDesktop, selectedDesktop, route.hosts),
    );
    const approvedProxy = Boolean(
      route &&
        selectedProxy &&
        !usedDesktop &&
        matchesBrowserEgressProxy(currentProxy, selectedProxy, route.hosts),
    );
    const approvedRoute = approvedDesktop || approvedProxy ? route : undefined;

    if (approvedRoute && deps.sandbox.configureBrowserEgress) {
      if (!usedDesktop && !usedProxy && !interruptedSetup) {
        // A worker can exit after the sandbox installs the proxy but before it records the route.
        const setup = await deps.prisma.run.updateMany({
          where: lease,
          data: { browserEgressRoute: "installing" },
        });
        context.signal.throwIfAborted();
        if (!setup.count) throw new Error("Run lost its lease before browser route setup.");
      }
      try {
        context.browserEgressActive = await deps.sandbox.configureBrowserEgress(
          computer,
          approvedRoute,
          context,
        );
      } catch (error) {
        // The sandbox may have installed the proxy before we lost the reply.
        if (context.screenLeaseId && deps.sandbox.releaseScreen) {
          const signal = deadlineSignal(BROWSER_EGRESS_CLEANUP_TIMEOUT_MS);
          const cleanup = deps.sandbox.releaseScreen(computer, {
            ...context,
            signal,
            browserEgressActive: true,
          });
          await bestEffort("retire unconfirmed browser route", withAbort(cleanup, signal));
        }
        context.signal.throwIfAborted();
        if (computerNeedsRecovery(error)) throw error;
        throw new BrowserEgressUnavailableError(error);
      }
    }
    if (
      eligible &&
      usedDesktop &&
      currentDesktop &&
      currentDesktop.deviceId === run.browserEgressDeviceId &&
      !approvedRoute
    )
      throw new BrowserEgressUnavailableError(undefined, "desktop");
    if (eligible && usedProxy && currentProxy && !approvedRoute)
      throw new BrowserEgressUnavailableError(undefined, "proxy");
    if (context.browserEgressActive && approvedDesktop && currentDesktop) {
      const { deviceId, revision } = currentDesktop;
      const saved = await deps.prisma.$transaction((tx) =>
        runAsSystemInTransaction(tx, "record the active browser route", async () => {
          if (!(await lockBrowserEgressPairing(tx, deviceId, run.userId))) return false;
          const result = await tx.run.updateMany({
            where: {
              ...lease,
              bot: { ...botScope, browserEgress: { path: ["revision"], equals: revision } },
            },
            data: { browserEgressRoute: "desktop", browserEgressDeviceId: deviceId },
          });
          return result.count > 0;
        }),
      );
      if (saved) {
        await deps.events.publishSpaceChange?.(run.spaceId, "runs");
        return;
      }
    } else if (context.browserEgressActive && approvedProxy && currentProxy) {
      const { revision } = currentProxy;
      const saved = await runAsSystem("record the active proxy browser route", async () => {
        const result = await deps.prisma.run.updateMany({
          where: {
            ...lease,
            bot: { ...botScope, browserEgress: { path: ["revision"], equals: revision } },
          },
          data: { browserEgressRoute: "proxy", browserEgressDeviceId: null },
        });
        return result.count > 0;
      });
      if (saved) {
        await deps.events.publishSpaceChange?.(run.spaceId, "runs");
        return;
      }
    }
    if (usedDesktop || usedProxy || interruptedSetup || context.browserEgressActive) {
      context.signal.throwIfAborted();
      try {
        if (!deps.sandbox.releaseScreen) throw new Error("Browser route cleanup is unavailable.");
        await deps.sandbox.releaseScreen(computer, {
          ...context,
          keepScreenWarm: true,
          browserEgressActive: true,
        });
      } catch (error) {
        context.signal.throwIfAborted();
        if (computerNeedsRecovery(error)) throw error;
        throw new BrowserEgressUnavailableError(error);
      }
      context.browserEgressActive = false;
    }
    const saved = await deps.prisma.run.updateMany({
      where: lease,
      data: { browserEgressRoute: "cloud", browserEgressDeviceId: null },
    });
    if (saved.count) await deps.events.publishSpaceChange?.(run.spaceId, "runs");
  };
}
