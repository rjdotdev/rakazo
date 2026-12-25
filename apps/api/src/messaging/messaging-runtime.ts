import type {
  ArtifactStore,
  JobPublisher,
  JobQueueOrder,
  MessagingInboundEvent,
  MessagingInboundMessage,
  MessagingSurface,
  SandboxProvider,
  SecretStore,
} from "@rakazo/adapter-kit";
import { createAdapterContext } from "@rakazo/adapter-kit";
import type { MessagingDelivery, MessagingInstallations, TeamChat } from "@rakazo/adapters";
import {
  applyMessagingOutboundStatus,
  createMessagingTeamChatHistory,
  messagingAddresses,
  toTeamChatInbound,
} from "@rakazo/adapters";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  accountDeactivated,
  PERSONAL_CONVERSATION_KEY,
  provisionMessagingIdentity,
  runAsSystem,
  spacePaused,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import type { Hono } from "hono";
import { transcribeInboundVoice } from "../calls/voice.js";
import { storeInboundAttachment } from "../content/artifacts.js";
import type { AppEnv } from "../env.js";
import type { InboundAttachmentStore } from "./inbound-attachments.js";
import { createDownloadBudget } from "./intake/download-budget.js";
import { DOWNLOAD_BUDGET_FILES } from "./intake/limits.js";
import { createMessagingInboundHandler } from "./messaging-inbound.js";
import { createMessagingReceipts } from "./messaging-receipts.js";
import { mountMessagingWebhookRoutes } from "./messaging-webhook.js";
import { TeamChatBridge } from "./team-chat-bridge.js";
import { createTeamChatInboundHandler } from "./team-chat-inbound.js";
import { prefersTeamChatSurface } from "./team-chat-startup.js";

/**
 * Messaging and team chat for one API process; `stopReceiving` ends polling while replies still
 * send, and `stop` also hands direct messages still settling to their backup jobs and ends
 * receipts.
 */
/**
 * The bot a workspace channel message goes to, and the conversation it has with it. Where the
 * channel offers personal bots, a mention by someone who linked this workspace to a bot of their
 * own goes to that bot, and so do their later replies in the thread. Otherwise a channel answers as
 * its own bot, so a message read just before its workspace moved to another bot still reaches the
 * bot the channel moved to. A channel whose own bot was archived returns to the workspace's bot
 * instead of going quiet.
 */
export async function workspaceChannelBot(
  prisma: Pick<
    PrismaClient,
    "externalConversation" | "externalMessage" | "messagingIdentity" | "bot" | "user"
  >,
  event: Pick<
    MessagingInboundMessage,
    "installationId" | "conversationKey" | "from" | "kind" | "handle" | "replyThreadId"
  > & { workspaceId: string; installationBotId: string },
): Promise<{ botId: string; conversationKey?: string; rereadThread?: boolean }> {
  const { conversationKey } = event;
  if (!conversationKey) return { botId: event.installationBotId };
  const key = {
    provider: "slack",
    workspaceId: event.workspaceId,
    externalKey: conversationKey,
  };
  const channel = await prisma.externalConversation.findUnique({
    where: { provider_workspaceId_externalKey: key },
    select: { id: true, botId: true, personalBots: true, bot: { select: { archivedAt: true } } },
  });
  if (!channel) return { botId: event.installationBotId, conversationKey };
  // Slack limits thread reads, so the channel's own bot reads again only to answer a mention.
  const rereadThread = channel.personalBots && event.kind === "mention";
  const identity = channel.personalBots
    ? await prisma.messagingIdentity.findUnique({
        where: { provider_address: { provider: key.provider, address: event.from } },
        select: { userId: true, botId: true, installationId: true },
      })
    : null;
  if (
    identity &&
    identity.installationId === event.installationId &&
    !(await accountDeactivated(prisma, identity.userId)) &&
    // Someone may link to a teammate's private bot, which is not theirs.
    (await prisma.bot.findFirst({
      where: { id: identity.botId, userId: identity.userId, archivedAt: null },
      select: { id: true },
    }))
  ) {
    const personalKey = `${PERSONAL_CONVERSATION_KEY}${conversationKey}:${identity.botId}`;
    const theirs =
      event.kind === "mention" ||
      (event.replyThreadId &&
        (await prisma.externalMessage.findFirst({
          where: {
            externalConversation: { ...key, externalKey: personalKey },
            replyThreadId: event.replyThreadId,
            senderId: event.from,
            kind: "mention",
          },
          select: { id: true },
        })));
    if (theirs) {
      // The channel may hold this message from before an edit added the mention. Its bot answers
      // nothing taken from it here, and keeps a message it already answered.
      const copy = { externalConversationId: channel.id, providerEventId: event.handle };
      const taken = await prisma.externalMessage.updateMany({
        where: {
          ...copy,
          kind: "ambient",
          status: { in: ["observed", "ignored", "deferred"] },
          // Thread history has a reason too, but encrypted; a routine's answer leaves no judgedAt.
          OR: [{ engagementReason: null }, { judgedAt: { not: null }, batchContext: null }],
        },
        data: { status: "ignored" },
      });
      if (
        taken.count ||
        !(await prisma.externalMessage.findFirst({ where: copy, select: { id: true } }))
      )
        return { botId: identity.botId, conversationKey: personalKey, rereadThread: true };
    }
  }
  if (!channel.bot.archivedAt) return { botId: channel.botId, conversationKey, rereadThread };
  const moved = await prisma.externalConversation.updateMany({
    where: { ...key, botId: channel.botId },
    data: { botId: event.installationBotId },
  });
  // Moved meanwhile by a bot change: answer as wherever it went.
  return moved.count
    ? { botId: event.installationBotId, conversationKey, rereadThread }
    : workspaceChannelBot(prisma, event);
}

/** Status view of the mounted messaging surface passed into the RPC router. */
export function messagingRouterStatus(
  messaging: MessagingSurface | undefined,
  openSignup: boolean,
  channelBotId?: string,
) {
  return {
    enabled: Boolean(messaging),
    get providers() {
      return messaging?.platforms().map((platform) => platform.provider) ?? [];
    },
    resolveProviders: messaging?.resolvePlatforms
      ? async () => (await messaging.resolvePlatforms!()).map((platform) => platform.provider)
      : undefined,
    get addresses() {
      return messagingAddresses(messaging?.platforms() ?? []);
    },
    resolveAddresses: messaging?.resolveAddresses?.bind(messaging),
    openSignup,
    ...(channelBotId && {
      channelBot: {
        botId: channelBotId,
        carries: (provider: string) =>
          prefersTeamChatSurface({ provider, isDirect: false }, channelBotId),
      },
    }),
  };
}

export async function startMessagingRuntime({
  app,
  prisma,
  events,
  jobs,
  sandbox,
  secrets,
  artifacts,
  env,
  messaging,
  messagingInstallations,
  delivery,
  teamChat,
}: {
  app: Hono;
  prisma: PrismaClient;
  events: ThreadEvents;
  jobs: Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn"> & JobQueueOrder;
  sandbox: SandboxProvider;
  secrets: SecretStore;
  artifacts: ArtifactStore;
  env: AppEnv;
  messaging: MessagingSurface;
  messagingInstallations: MessagingInstallations | undefined;
  delivery: MessagingDelivery;
  teamChat: TeamChat;
}): Promise<{ stopReceiving: () => Promise<void>; stop: () => Promise<void> }> {
  // Shared with stop so a shutdown during retry delays does not restart polling.
  let messagingStopped = false;
  let clearMessagingRetryDelay: (() => void) | undefined;
  const receipts = createMessagingReceipts(messaging);
  const stores = createInboundAttachmentStores({
    prisma,
    artifacts,
    maxUploadSizeBytes: env.maxUploadSizeBytes,
  });
  const inboundDeps = {
    prisma,
    events,
    jobs,
    delivery,
    sandbox,
    provision: (request) => provisionMessagingIdentity(prisma, request),
    openSignup: env.messagingOpenSignup,
    acknowledge: receipts.acknowledge,
    storeAttachment: stores.direct,
    transcribe: ({ spaceId, userId, audio, mimeType, signal }) =>
      transcribeInboundVoice(
        {
          prisma,
          secrets,
          env: {
            mcpAllowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
            deploymentVoice: env.deploymentVoice,
          },
        },
        { spaceId, userId },
        { audio, mimeType, signal },
      ),
  } satisfies Parameters<typeof createMessagingInboundHandler>[0];
  const inbound = createMessagingInboundHandler(inboundDeps);
  const handleTeamChatInbound = createTeamChatInboundHandler(inboundDeps, inbound, teamChat);
  const bridges = new Map<string, TeamChatBridge>();
  /** One bridge per bot and connected workspace; it holds no timers, so it is never stopped. */
  const bridgeFor = (
    botId: string,
    installation?: { id: string; workspaceId: string },
    providerId = "slack",
  ) => {
    // A workspace moved to another bot gets a new bridge: each holds its bot.
    const key = installation
      ? `${providerId}:${installation.id}:${botId}`
      : `static:${providerId}:${botId}`;
    let bridge = bridges.get(key);
    if (!bridge) {
      bridge = new TeamChatBridge({
        prisma,
        teamChat,
        jobs,
        fetchThreadHistory: createMessagingTeamChatHistory(messaging),
        storeAttachment: stores.teamChat,
        transcribe: inboundDeps.transcribe,
        readAttachmentBytes: async ({ spaceId, userId, botId, artifactId, signal }) => {
          const row = await prisma.artifact.findFirst({
            where: { id: artifactId, spaceId, botId },
            select: { storageKey: true },
          });
          return row
            ? artifacts.get(row.storageKey, {
                ...createAdapterContext({ spaceId, userId }, botId, `artifact-get:${artifactId}`),
                ...(signal ? { signal } : {}),
              })
            : null;
        },
        providerId,
        botId,
        workspaceId: installation?.workspaceId,
        isAvailable: installation
          ? async () => Boolean(await messagingInstallations?.isActive(installation.id))
          : undefined,
        acknowledge: receipts.acknowledge,
      });
      bridges.set(key, bridge);
    }
    return bridge;
  };
  const handleBusinessInbound = async (
    event: Extract<MessagingInboundEvent, { type: "message" }>,
  ) => {
    if (!event.businessOwnerAddress) return;
    const ownerIdentity = await prisma.messagingIdentity.findUnique({
      where: {
        provider_address: {
          provider: event.provider,
          address: event.businessOwnerAddress,
        },
      },
      select: { userId: true, spaceId: true, botId: true },
    });
    if (!ownerIdentity) return;
    if (await accountDeactivated(prisma, ownerIdentity.userId)) return;
    if (await spacePaused(prisma, ownerIdentity.spaceId)) return;
    const bot = await prisma.bot.findFirst({
      where: { id: ownerIdentity.botId, userId: ownerIdentity.userId, archivedAt: null },
      select: { id: true },
    });
    if (!bot) return;
    const mapped = toTeamChatInbound({
      ...event,
      workspaceId: `${event.workspaceId ?? "biz"}:${ownerIdentity.botId}`,
    });
    if (!mapped) return;
    const bridge = bridgeFor(ownerIdentity.botId, undefined, event.provider);
    if (await bridge.paused()) return;
    await bridge.receive(mapped);
  };
  const handleInbound = async (event: MessagingInboundEvent) => {
    if (event.type !== "message") {
      await applyMessagingOutboundStatus(prisma, event);
      return;
    }
    if (event.businessOwnerAddress || event.workspaceId?.startsWith("biz:")) {
      await handleBusinessInbound(event);
      return;
    }
    if (event.installationBotId && !event.isDirect) {
      if (!event.installationId || !event.workspaceId) return;
      const { workspaceId, installationBotId } = event;
      const { botId, ...channel } = await workspaceChannelBot(prisma, {
        ...event,
        workspaceId,
        installationBotId,
      });
      await handleTeamChatInbound(bridgeFor(botId, { id: event.installationId, workspaceId }), {
        ...event,
        ...channel,
      });
      return;
    }
    if (
      !event.installationBotId &&
      env.teamChatBotId &&
      prefersTeamChatSurface(event, env.teamChatBotId)
    ) {
      await handleTeamChatInbound(bridgeFor(env.teamChatBotId), event);
      return;
    }
    await inbound(event);
  };
  messaging.onInbound((event) => runAsSystem("messaging inbound", () => handleInbound(event)));
  mountMessagingWebhookRoutes(app, { messaging });
  // Start polling adapters now rather than on the first webhook or send; a second poller
  // elsewhere would fight this one for Telegram's single getUpdates slot. Bounded retries
  // cover transient startup failures, otherwise polling-only bots stay dark.
  const messagingInitTask = (async () => {
    const delayMs = [0, 2_000, 10_000];
    for (let attempt = 0; attempt < delayMs.length; attempt += 1) {
      if (messagingStopped) return;
      if (delayMs[attempt]! > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delayMs[attempt]);
          clearMessagingRetryDelay = () => {
            clearTimeout(timer);
            clearMessagingRetryDelay = undefined;
            resolve();
          };
        });
        clearMessagingRetryDelay = undefined;
      }
      if (messagingStopped) return;
      try {
        await messaging.initialize?.();
        return;
      } catch (error) {
        getLogger().error(
          attempt === delayMs.length - 1
            ? "messaging surface initialize failed"
            : "messaging surface initialize failed; retrying",
          error,
        );
      }
    }
  })();
  const stopReceiving = async () => {
    // First, while the process is surely still up: the backup jobs of direct messages still
    // settling are due soon, should it be killed before `stop` hands them over.
    const handOffPrepared = inbound.prepareHandOff();
    messagingStopped = true;
    clearMessagingRetryDelay?.();
    await messagingInitTask.catch(() => undefined);
    await messaging.stopReceiving?.();
    await handOffPrepared;
  };
  return {
    stopReceiving,
    stop: async () => {
      await stopReceiving();
      // Downloads still running here get what is left of the grace; then their jobs take over.
      await inbound.handOffPending();
      receipts.stop();
      await messaging.shutdown?.();
    },
  };
}

/**
 * The attachment stores of one process. Direct-message files share its download budget and take
 * the time they need; team-chat files keep their short wait outside it, so they never queue
 * behind a direct message's video.
 */
export function createInboundAttachmentStores(deps: {
  prisma: PrismaClient;
  artifacts: ArtifactStore;
  maxUploadSizeBytes: number;
}): { direct: InboundAttachmentStore; teamChat: InboundAttachmentStore } {
  const downloadBudget = createDownloadBudget(DOWNLOAD_BUDGET_FILES * deps.maxUploadSizeBytes);
  const store =
    (budget?: typeof downloadBudget): InboundAttachmentStore =>
    ({ spaceId, userId, ...input }) =>
      storeInboundAttachment(
        { ...deps, ...(budget ? { downloadBudget: budget } : {}) },
        { spaceId, userId },
        input,
      );
  return { direct: store(downloadBudget), teamChat: store() };
}
