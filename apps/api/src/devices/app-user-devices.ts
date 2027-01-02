import type { SecretStore } from "@rakazo/adapter-kit";
import {
  BROWSER_EGRESS_RUN_TRIGGERS,
  browserEgressApproval,
  browserEgressBotScope,
  browserEgressDeviceScope,
  browserEgressProxyRecord,
  createBrowserEgressRelay,
  matchesBrowserEgressApproval,
  matchesBrowserEgressProxy,
  UserDeviceHub,
  UserDevices,
  userDeviceForwardSecret,
  userDeviceInternalAddress,
} from "@rakazo/adapters";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import type { AppEnv } from "../env.js";
import { allowDeviceDrain } from "../http/drain.js";

export async function appUserDevices(
  prisma: PrismaClient,
  env: AppEnv,
  events: ThreadEvents,
  secrets: SecretStore,
  signal: AbortSignal,
) {
  const userDeviceSecret = userDeviceForwardSecret(env.encryptionKey);
  const address = await userDeviceInternalAddress(env);
  const userDeviceHub = env.userDevicesEnabled
    ? new UserDeviceHub({ prisma, address, onAuthenticated: allowDeviceDrain })
    : undefined;
  const userDevices = userDeviceHub
    ? new UserDevices({ prisma, forwardSecret: userDeviceSecret, hub: userDeviceHub })
    : undefined;
  const browserEgressEnabled = URL.parse(env.webOrigin)?.protocol === "https:";
  const desktopBrowserEgressEnabled = Boolean(userDevices) && browserEgressEnabled;
  const browserEgressSupported = Boolean(userDevices) || browserEgressEnabled;
  const browserEgress = browserEgressSupported
    ? createBrowserEgressRelay({
        secret: userDeviceSecret,
        address,
        devices: userDevices,
        async authorize(grant, host) {
          const [run, pairing] = await runAsSystem("check an active browser route", () =>
            Promise.all([
              prisma.run.findFirst({
                where: {
                  id: grant.runId,
                  botId: grant.botId,
                  userId: grant.userId,
                  spaceId: grant.spaceId,
                  trigger: { in: BROWSER_EGRESS_RUN_TRIGGERS },
                  status: "running",
                  leaseFence: grant.fence,
                  leaseExpiresAt: { gt: new Date() },
                  browserEgressRoute: "desktop",
                  browserEgressDeviceId: grant.deviceId,
                  bot: browserEgressBotScope(grant.userId),
                },
                select: { leaseExpiresAt: true, bot: { select: { browserEgress: true } } },
              }),
              prisma.userDevice.findFirst({
                where: browserEgressDeviceScope(grant.deviceId, grant.userId),
                select: { id: true },
              }),
            ]),
          );
          if (!run || !pairing) return null;
          const approval = browserEgressApproval(run.bot.browserEgress);
          return matchesBrowserEgressApproval(approval, grant, [host])
            ? (run.leaseExpiresAt?.getTime() ?? null)
            : null;
        },
        async authorizeProxy(grant, host) {
          const run = await runAsSystem("check an active proxy browser route", () =>
            prisma.run.findFirst({
              where: {
                id: grant.runId,
                botId: grant.botId,
                userId: grant.userId,
                spaceId: grant.spaceId,
                trigger: { in: BROWSER_EGRESS_RUN_TRIGGERS },
                status: "running",
                leaseFence: grant.fence,
                leaseExpiresAt: { gt: new Date() },
                browserEgressRoute: "proxy",
                bot: browserEgressBotScope(grant.userId),
              },
              select: { leaseExpiresAt: true, bot: { select: { browserEgress: true } } },
            }),
          );
          const leaseExpiresAt = run?.leaseExpiresAt?.getTime();
          if (!run || !leaseExpiresAt) return null;
          const proxy = browserEgressProxyRecord(run.bot.browserEgress);
          if (!proxy || !matchesBrowserEgressProxy(proxy, grant, [host])) return null;
          const password = proxy.passwordCiphertext
            ? await secrets.load(proxy.passwordCiphertext, {
                recordId: `browser-egress:${grant.botId}`,
              })
            : undefined;
          return {
            leaseExpiresAt,
            proxy: { url: proxy.url, username: proxy.username, password },
          };
        },
        followChanges(grant, changed, cancelled) {
          const space = async () => {
            for await (const kind of events.followSpaceChanges?.(grant.spaceId, cancelled) ?? []) {
              if (kind === "runs" || kind === "browserRouting") changed();
            }
          };
          const membership = async () => {
            for await (const _ of events.followSpaceRosterChanges?.(
              grant.spaceId,
              grant.userId,
              cancelled,
            ) ?? [])
              changed();
          };
          return Promise.all([space(), membership()]);
        },
      })
    : undefined;
  signal.addEventListener("abort", () => browserEgress?.close(), { once: true });
  const deviceUpgrade =
    userDeviceHub || browserEgress
      ? {
          handleUpgrade: (...args: Parameters<UserDeviceHub["handleUpgrade"]>) => {
            if (!browserEgress?.handleUpgrade(...args)) userDeviceHub?.handleUpgrade(...args);
          },
        }
      : undefined;
  return {
    userDeviceSecret,
    userDeviceHub,
    userDevices,
    deviceUpgrade,
    browserEgressEnabled,
    desktopBrowserEgressEnabled,
  };
}
