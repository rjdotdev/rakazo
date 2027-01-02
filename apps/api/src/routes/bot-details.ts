import { randomUUID } from "node:crypto";
import {
  browserEgressBotScope,
  browserEgressDeviceScope,
  browserEgressProxyRecord,
} from "@rakazo/adapters";
import { BrowserEgressSettings } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { runAsSystem } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { RouterContext } from "./context.js";

export function botDetailsRoutes({ authed, deps, repos }: RouterContext) {
  return {
    get: authed.bots.get.handler(async ({ context, input }) => {
      const found = await repos.getBotView(context.actor, input.botId);
      return {
        ...found,
        meetingVoiceAvailable: deps.meetings?.voiceAvailable(context.actor.spaceId),
        meetingsEnabled: await deps.meetings?.visible(context.actor, found.id),
      };
    }),
    browserEgress: authed.bots.browserEgress.handler(async ({ context, input }) => {
      const bot = await repos.getBot(context.actor, input.botId);
      if (bot.userId !== context.actor.userId) {
        return { available: false, desktopAvailable: false, setting: null };
      }
      const scoped = Boolean(
        deps.browserEgressEnabled === true &&
          (await deps.prisma.bot.findFirst({
            where: { id: bot.id, ...browserEgressBotScope(bot.userId) },
            select: { id: true },
          })),
      );
      const desktopAvailable =
        scoped && (deps.desktopBrowserEgressEnabled ?? Boolean(deps.userDevices));
      const proxy = browserEgressProxyRecord(bot.browserEgress);
      if (proxy) {
        return {
          available: scoped,
          desktopAvailable,
          setting: {
            kind: "proxy" as const,
            url: proxy.url,
            ...(proxy.username ? { username: proxy.username } : {}),
            hasPassword: Boolean(proxy.passwordCiphertext),
            hosts: proxy.hosts,
          },
        };
      }
      const setting = BrowserEgressSettings.safeParse(bot.browserEgress).data;
      if (!setting) return { available: scoped, desktopAvailable, setting: null };
      const paired = await runAsSystem("check the bot owner's browser routing pairing", () =>
        deps.prisma.userDevice.findFirst({
          where: browserEgressDeviceScope(setting.deviceId, bot.userId),
          select: { id: true },
        }),
      );
      return { available: scoped, desktopAvailable, setting: paired ? setting : null };
    }),
    setBrowserEgressProxy: authed.bots.setBrowserEgressProxy.handler(async ({ context, input }) => {
      const { userId, spaceId } = context.actor;
      const bot = await repos.getBot(context.actor, input.botId);
      if (bot.userId !== userId) {
        throw new ClientError("FORBIDDEN", "Only the bot owner can set browser routing.");
      }
      if (deps.browserEgressEnabled !== true) {
        throw new ClientError("BAD_REQUEST", "Browser routing requires HTTPS.");
      }
      const eligible = await deps.prisma.bot.findFirst({
        where: { id: bot.id, ...browserEgressBotScope(userId) },
        select: { id: true },
      });
      if (!eligible) {
        throw new ClientError(
          "FORBIDDEN",
          "Browser routing is only available for your private dedicated bots.",
        );
      }
      const existingProxy = browserEgressProxyRecord(bot.browserEgress);
      const recordId = `browser-egress:${bot.id}`;
      const username = input.username?.trim() || undefined;
      const hosts = [...new Set(input.hosts)];
      let newCiphertext: string | undefined;
      let passwordCiphertext: string | undefined;
      if (input.password && input.password.length > 0) {
        const operationId = randomUUID();
        const sealed = await deps.secrets.put(
          input.password,
          {
            operationId,
            traceId: operationId,
            spaceId,
            userId,
            signal: context.signal ?? new AbortController().signal,
          },
          { recordId },
        );
        newCiphertext = sealed.ciphertext;
        passwordCiphertext = sealed.ciphertext;
      } else if (input.keepPassword && existingProxy?.passwordCiphertext) {
        passwordCiphertext = existingProxy.passwordCiphertext;
      }

      const record = {
        kind: "proxy" as const,
        url: input.url,
        ...(username ? { username } : {}),
        ...(passwordCiphertext ? { passwordCiphertext } : {}),
        hosts,
        revision: randomUUID(),
      };
      try {
        const updated = await deps.prisma.bot.updateMany({
          where: { id: bot.id, spaceId, userId },
          data: { browserEgress: record },
        });
        if (!updated.count) throw new ClientError("NOT_FOUND", "Bot not found.");
      } catch (error) {
        if (newCiphertext) {
          await bestEffort(
            "clean up unsaved browser proxy password",
            deps.secrets.delete(newCiphertext, { recordId }),
          );
        }
        throw error;
      }
      if (
        existingProxy?.passwordCiphertext &&
        existingProxy.passwordCiphertext !== passwordCiphertext
      ) {
        await bestEffort(
          "delete replaced browser proxy password",
          deps.secrets.delete(existingProxy.passwordCiphertext, { recordId }),
        );
      }
      await deps.events.publishSpaceChange?.(spaceId, "browserRouting");
      return {
        kind: "proxy" as const,
        url: input.url,
        ...(username ? { username } : {}),
        hasPassword: Boolean(passwordCiphertext),
        hosts,
      };
    }),
    clearBrowserEgress: authed.bots.clearBrowserEgress.handler(async ({ context, input }) => {
      const { userId, spaceId } = context.actor;
      const bot = await repos.getBot(context.actor, input.botId);
      if (bot.userId !== userId)
        throw new ClientError("FORBIDDEN", "Only the bot owner can set browser routing.");
      const existingProxy = browserEgressProxyRecord(bot.browserEgress);
      const updated = await deps.prisma.bot.updateMany({
        where: { id: bot.id, spaceId, userId },
        // Move the consent revision even if no route has been saved yet.
        data: { browserEgress: { revision: randomUUID() } },
      });
      if (!updated.count) throw new ClientError("NOT_FOUND", "Bot not found.");
      if (existingProxy?.passwordCiphertext) {
        await bestEffort(
          "delete cleared browser proxy password",
          deps.secrets.delete(existingProxy.passwordCiphertext, {
            recordId: `browser-egress:${bot.id}`,
          }),
        );
      }
      await deps.events.publishSpaceChange?.(spaceId, "browserRouting");
      return null;
    }),
  };
}
