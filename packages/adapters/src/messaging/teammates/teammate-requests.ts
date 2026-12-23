import type {
  AdapterContext,
  JobPublisher,
  MessagingInboundMessage,
  MessagingSurface,
} from "@rakazo/adapter-kit";
import { teammateSummaryJob, teammateSummaryJobKey } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import {
  ClientError,
  deadlineSignal,
  parseMessagingCommand,
  redactSecrets,
  sanitizeMessagingLabel,
  sliceWellFormed,
} from "@rakazo/core";
import type { Prisma, PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  LeaseHeldError,
  normalizeMessagingLinkCode,
  runAsSystem,
  storedMessageBlocks,
  withLease,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { MessagingSendError } from "../chat-sdk-surface.js";
import type { MessagingDelivery } from "../messaging-delivery.js";
import { MESSAGING_SEND_TIMEOUT_MS } from "../messaging-platform-descriptor.js";
import { splitOutboundBody } from "../messaging-platforms.js";
import { TEAMMATE_LIMITS } from "./teammate-limits.js";
import type { SummarizeReplies } from "./teammate-summary.js";
import { messageTeammatesArgs, shareTeammateReplyArgs } from "./teammate-tools.tool-definition.js";

/** The person asking, their own bot, and the chat they asked in. */
export type TeammateRequester = {
  userId: string;
  spaceId: string;
  botId: string;
  threadId: string;
  /** Their linked chat app, when they asked from it. */
  identityId: string | null;
};

type Workspace = { provider: string; workspaceId: string };
type Teammate = Workspace & { id: string; name: string; handle?: string };
type Row = Prisma.TeammateRequestGetPayload<object>;
type Reply = Extract<MessageBlock, { kind: "teammate_replies" }>["replies"][number];

/** A refusal the requester is told, never a fault. */
export class TeammateRefusal extends ClientError {
  constructor(message: string) {
    super("UNPROCESSABLE_CONTENT", message);
    this.name = "TeammateRefusal";
  }
}

const FIND_LIMIT = 50;
/** How long after the last reply the backup job runs, past the summary this process writes. */
const SUMMARY_BACKUP_MS = 2 * 60_000;
const SUMMARY_LEASE_MS = 90_000;
const DAY_MS = 24 * 60 * 60_000;

export class TeammateRequests {
  constructor(
    private readonly deps: {
      prisma: PrismaClient;
      messaging: MessagingSurface;
      jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">;
      events: Pick<ThreadEvents, "notify">;
      delivery: Pick<MessagingDelivery, "recordIn" | "send">;
      summarize: SummarizeReplies;
    },
  ) {}

  /**
   * The workspaces this person may message from: their own bot, in a workspace of its Space that
   * they connected or linked.
   */
  private async workspaces(
    db: PrismaClient | Prisma.TransactionClient,
    requester: TeammateRequester,
  ): Promise<Workspace[]> {
    const { userId, spaceId, botId } = requester;
    const bot = await db.bot.findFirst({
      where: { id: botId, spaceId, userId, archivedAt: null },
      select: { id: true },
    });
    const member = await db.spaceMember.findFirst({
      where: { spaceId, userId },
      select: { id: true },
    });
    // Only workspace installs can be listed here; the deployment's own bot has none.
    if (!bot || !member || !this.deps.messaging.listMembers) return [];
    const rows = await db.messagingInstallation.findMany({
      where: { spaceId, OR: [{ userId }, { identities: { some: { userId } } }] },
      select: { provider: true, workspaceId: true },
    });
    const platforms = this.deps.messaging.platforms();
    return rows.filter((row) =>
      platforms.some((p) => p.provider === row.provider && p.capabilities.memberDirectory),
    );
  }

  async available(requester: TeammateRequester): Promise<boolean> {
    return runAsSystem("check teammate messaging", async () =>
      Boolean((await this.workspaces(this.deps.prisma, requester)).length),
    );
  }

  private context(requester: TeammateRequester, signal?: AbortSignal): AdapterContext {
    const operationId = `teammates:${requester.botId}`;
    return {
      operationId,
      traceId: operationId,
      spaceId: requester.spaceId,
      userId: requester.userId,
      botId: requester.botId,
      signal: deadlineSignal(MESSAGING_SEND_TIMEOUT_MS, signal),
    };
  }

  private async directory(requester: TeammateRequester, signal?: AbortSignal) {
    const teammates = new Map<string, Teammate>();
    let truncated = false;
    for (const { provider, workspaceId } of await this.workspaces(this.deps.prisma, requester)) {
      const listed = await this.deps.messaging.listMembers?.(
        provider,
        workspaceId,
        this.context(requester, signal),
      );
      truncated ||= Boolean(listed?.truncated);
      for (const member of listed?.members ?? []) {
        const id = `${workspaceId}:${member.id}`;
        teammates.set(id, {
          provider,
          workspaceId,
          id,
          name: sanitizeMessagingLabel(member.name) || member.id,
          ...(member.handle && { handle: sanitizeMessagingLabel(member.handle) }),
        });
      }
    }
    return { teammates, truncated };
  }

  async find(requester: TeammateRequester, query: string | undefined, signal?: AbortSignal) {
    return runAsSystem("find teammates", async () => {
      const { teammates, truncated } = await this.directory(requester, signal);
      const wanted = query?.toLocaleLowerCase() ?? "";
      const matches = [...teammates.values()].filter((teammate) =>
        `${teammate.name} ${teammate.handle ?? ""}`.toLocaleLowerCase().includes(wanted),
      );
      return {
        teammates: matches.slice(0, FIND_LIMIT).map(({ id, name, handle }) => ({
          id,
          name,
          ...(handle && { handle }),
        })),
        truncated: truncated || matches.length > FIND_LIMIT,
      };
    });
  }

  /** The text of a message in the requester's chat, as it would be forwarded. */
  private async forwarded(
    requester: TeammateRequester,
    which: "quoted" | "latest",
    sourceMessageId: string | null | undefined,
  ): Promise<string> {
    const { threadId } = requester;
    const source = sourceMessageId
      ? await this.deps.prisma.message.findFirst({
          where: { id: sourceMessageId, threadId },
          select: { seq: true, replyToMessageId: true },
        })
      : null;
    const message =
      which === "quoted"
        ? source?.replyToMessageId &&
          (await this.deps.prisma.message.findFirst({
            where: { id: source.replyToMessageId, threadId },
          }))
        : await this.deps.prisma.message.findFirst({
            where: { threadId, role: "bot", ...(source && { seq: { lt: source.seq } }) },
            orderBy: { seq: "desc" },
          });
    const blocks = message ? storedMessageBlocks(message) : [];
    const text = blocks
      .flatMap((block) => (block.kind === "text" ? [block.text] : []))
      .join("\n\n")
      .trim();
    if (!text) throw new TeammateRefusal("There is no message text to forward.");
    if (blocks.some((block) => block.kind === "file" || block.kind === "image"))
      throw new TeammateRefusal("A message with files cannot be forwarded.");
    if (text.length > TEAMMATE_LIMITS.forwardMaxLength)
      throw new TeammateRefusal(
        `That message is longer than ${TEAMMATE_LIMITS.forwardMaxLength} characters, too long to forward.`,
      );
    return text;
  }

  /** The exact request an approval binds, and the card that shows it. */
  async prepare(
    requester: TeammateRequester,
    input: Record<string, unknown>,
    secrets: readonly string[],
    signal?: AbortSignal,
    sourceMessageId?: string | null,
  ) {
    return runAsSystem("prepare a teammate message", async () => {
      const parsed = messageTeammatesArgs.safeParse(input);
      if (!parsed.success)
        throw new TeammateRefusal(
          `Send recipients (at most ${TEAMMATE_LIMITS.recipientsPerRequest} ids from find_teammates) and a message of at most ${TEAMMATE_LIMITS.messageMaxLength} characters.`,
        );
      const { forward } = parsed.data;
      const message = forward
        ? `${parsed.data.message}\n\nForwarded message:\n${await this.forwarded(requester, forward, sourceMessageId)}`
        : parsed.data.message;
      if (redactSecrets(message, secrets) !== message)
        throw new TeammateRefusal("A message to teammates cannot contain credentials.");
      const { teammates } = await this.directory(requester, signal);
      const ids = [...new Set(parsed.data.recipients)];
      const recipients = ids.map((id) => teammates.get(id));
      if (recipients.some((teammate) => !teammate))
        throw new TeammateRefusal(
          "Only full, active members of your connected workspace can be messaged. Use ids from find_teammates.",
        );
      const chosen = recipients as Teammate[];
      if (new Set(chosen.map((teammate) => teammate.workspaceId)).size > 1)
        throw new TeammateRefusal("Message one workspace at a time.");
      const [user, bot] = await Promise.all([
        this.deps.prisma.user.findUniqueOrThrow({
          where: { id: requester.userId },
          select: { name: true },
        }),
        this.deps.prisma.bot.findUniqueOrThrow({
          where: { id: requester.botId },
          select: { name: true },
        }),
      ]);
      const text = `From ${sanitizeMessagingLabel(user.name)}, sent by ${sanitizeMessagingLabel(bot.name)}:\n${message}\n\nReply in this thread. Your first reply is passed back. Reply STOP to stop these requests.`;
      const names = chosen.map((teammate) =>
        teammate.handle ? `${teammate.name} (@${teammate.handle})` : teammate.name,
      );
      return {
        args: {
          message,
          text,
          recipients: chosen.map(({ id, name }) => ({ id, name })),
        },
        summary: {
          title: `Message ${names.length} ${names.length === 1 ? "teammate" : "teammates"}`,
          lines: [`To: ${names.join(", ")}`, "", text],
        },
      };
    });
  }

  /**
   * Sends an approved request. Each recipient is claimed before its send, so a repeat of the
   * same request reports what happened and sends nothing.
   */
  async send(
    requester: TeammateRequester,
    requestId: string,
    request: { message: string; text: string; recipients: { id: string; name: string }[] },
    signal?: AbortSignal,
  ) {
    return runAsSystem("message teammates", async () => {
      const prior = await this.rows(requestId);
      if (prior.length) return this.report(await this.settleInterrupted(prior));
      const { teammates } = await this.directory(requester, signal);
      const workspaceId = request.recipients[0]?.id.split(":")[0];
      const workspace = (await this.workspaces(this.deps.prisma, requester)).find(
        (row) => row.workspaceId === workspaceId,
      );
      if (!workspace)
        throw new TeammateRefusal("You can no longer message teammates in that workspace.");
      await this.claim(requester, requestId, workspace, request, teammates);
      for (const row of await this.rows(requestId)) {
        if (row.status !== "sending") continue;
        await this.sendOne(requester, row, request.text, signal);
      }
      const rows = await this.rows(requestId);
      if (!rows.some((row) => row.status === "sent" || row.status === "sending")) {
        // Nobody can answer, so there is nothing to summarize: the result says it all.
        await this.deps.prisma.$transaction(async (tx) => {
          await tx.teammateRequest.updateMany({
            where: { requestId },
            data: { summarizedAt: new Date() },
          });
          await this.deps.jobs.cancelIn(tx, teammateSummaryJobKey(requestId));
        });
      } else await this.summarizeIfComplete(requestId);
      return this.report(rows);
    });
  }

  /** Under the workspace's lock: who may still be asked, recorded with the deadline's job. */
  private async claim(
    requester: TeammateRequester,
    requestId: string,
    { provider, workspaceId }: Workspace,
    request: { message: string; recipients: { id: string; name: string }[] },
    teammates: ReadonlyMap<string, Teammate>,
  ): Promise<void> {
    await this.deps.prisma.$transaction(async (tx) => {
      // The requester's daily limit spans workspaces; a recipient's spans requesters. Always in
      // this order.
      await lock(tx, `teammates:requester:${requester.userId}`);
      await lock(tx, `teammates:${provider}:${workspaceId}`);
      const allowed = await this.workspaces(tx, requester);
      if (!allowed.some((row) => row.provider === provider && row.workspaceId === workspaceId))
        throw new TeammateRefusal("You can no longer message teammates in that workspace.");
      const now = Date.now();
      const expiresAt = new Date(now + TEAMMATE_LIMITS.expiryMs);
      const counted = {
        status: { in: ["sending", "sent", "unknown"] },
        createdAt: { gt: new Date(now - DAY_MS) },
      };
      let byRequester = await tx.teammateRequest.count({
        where: { userId: requester.userId, ...counted },
      });
      let claimed = 0;
      for (const { id, name } of request.recipients) {
        const to = { provider, workspaceId, recipient: id };
        const reason = await this.refusal(tx, requester, to, {
          member: teammates.get(id)?.workspaceId === workspaceId,
          byRequester,
          counted,
        });
        if (!reason) {
          byRequester += 1;
          claimed += 1;
        }
        await tx.teammateRequest.create({
          data: {
            ...to,
            requestId,
            recipientName: name,
            spaceId: requester.spaceId,
            userId: requester.userId,
            botId: requester.botId,
            threadId: requester.threadId,
            identityId: requester.identityId,
            message: request.message,
            status: reason ? "refused" : "sending",
            reason,
            expiresAt,
          },
        });
      }
      if (claimed) await this.deps.jobs.enqueueIn(tx, teammateSummaryJob(requestId, expiresAt));
    });
  }

  private async refusal(
    tx: Prisma.TransactionClient,
    requester: TeammateRequester,
    to: Workspace & { recipient: string },
    checks: {
      member: boolean;
      byRequester: number;
      counted: Prisma.TeammateRequestWhereInput;
    },
  ): Promise<string | null> {
    if (!checks.member) return "no longer a full member of the workspace";
    const stopped = await tx.teammateOptOut.findUnique({
      where: {
        provider_workspaceId_address: {
          provider: to.provider,
          workspaceId: to.workspaceId,
          address: to.recipient,
        },
      },
    });
    if (stopped) return "replied STOP to these requests";
    if (checks.byRequester >= TEAMMATE_LIMITS.recipientsPerRequesterPerDay)
      return "you reached your daily limit";
    const open = await tx.teammateRequest.count({
      where: {
        ...to,
        userId: requester.userId,
        status: { in: ["sending", "sent"] },
        reply: null,
        summarizedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (open) return "still has your earlier request open";
    const received = await tx.teammateRequest.count({ where: { ...to, ...checks.counted } });
    return received >= TEAMMATE_LIMITS.receivedPerRecipientPerDay
      ? "reached their daily limit of requests"
      : null;
  }

  private async sendOne(
    requester: TeammateRequester,
    row: Row,
    text: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const record = (data: Prisma.TeammateRequestUpdateManyMutationInput) =>
      this.deps.prisma.teammateRequest.updateMany({ where: { id: row.id }, data });
    if (signal?.aborted) {
      await record({ status: "failed", reason: "the request was cancelled first" });
      return;
    }
    let threadId: string;
    try {
      threadId = await this.deps.messaging.openDirectThread(
        row.provider,
        row.recipient,
        this.context(requester, signal),
      );
    } catch (error) {
      getLogger().warn("teammate direct message not opened", { error });
      await record({ status: "failed", reason: "the chat app could not open a direct message" });
      return;
    }
    let handle: string;
    try {
      ({ handle } = await this.deps.messaging.sendToThread(
        { threadId, body: text, idempotencyKey: `teammates:${row.requestId}:${row.recipient}` },
        this.context(requester, signal),
      ));
    } catch (error) {
      getLogger().warn("teammate message not confirmed", { error });
      await record(
        refusedBySend(error)
          ? { status: "failed", reason: "the chat app refused the message" }
          : { status: "unknown" },
      );
      return;
    }
    await record({ status: "sent", handle });
  }

  private rows(requestId: string): Promise<Row[]> {
    return this.deps.prisma.teammateRequest.findMany({
      where: { requestId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  /** A claim left mid-send may have gone out: it is reported as unconfirmed, never resent. */
  private async settleInterrupted(rows: Row[]): Promise<Row[]> {
    await this.deps.prisma.teammateRequest.updateMany({
      where: { requestId: rows[0]!.requestId, status: "sending" },
      data: { status: "unknown" },
    });
    return rows.map((row) => (row.status === "sending" ? { ...row, status: "unknown" } : row));
  }

  private report(rows: Row[]) {
    const named = (status: string) =>
      rows.filter((row) => row.status === status).map((row) => row.recipientName);
    return {
      sent: named("sent"),
      not_sent: rows
        .filter((row) => row.status === "refused" || row.status === "failed")
        .map((row) => ({ name: row.recipientName, reason: row.reason })),
      unconfirmed: named("unknown"),
    };
  }

  /** Channels of a workspace this bot has been in, the only places a reply can be shared to. */
  private async channels(requester: TeammateRequester, { provider, workspaceId }: Workspace) {
    const { botId, spaceId } = requester;
    const rows = await this.deps.prisma.externalConversation.findMany({
      where: { botId, spaceId, provider, workspaceId, displayName: { not: null } },
      select: { id: true, displayName: true, conversationId: true },
    });
    return rows.map((row) => ({
      id: row.id,
      name: sanitizeMessagingLabel(row.displayName!).replace(/^#/, ""),
      // The channel itself, not the thread its latest message was in.
      threadId: row.conversationId.split(":").slice(0, 2).join(":"),
    }));
  }

  /** One answer to the requester, and the post that would share it. */
  private async shared(requester: TeammateRequester, where: { id: string }) {
    const { userId, botId, threadId } = requester;
    const reply = await this.deps.prisma.teammateRequest.findFirst({
      where: { ...where, userId, botId, threadId, reply: { not: null } },
    });
    const workspace =
      reply &&
      (await this.workspaces(this.deps.prisma, requester)).find(
        (row) => row.provider === reply.provider && row.workspaceId === reply.workspaceId,
      );
    if (!reply || !workspace) throw new TeammateRefusal("That reply can no longer be shared.");
    const user = await this.deps.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { name: true },
    });
    const quoted = reply.reply!.replaceAll("\n", "\n> ");
    return {
      reply,
      workspace,
      text: `${reply.recipientName} replied to ${sanitizeMessagingLabel(user.name)}:\n> ${quoted}`,
    };
  }

  /** The exact post an approval binds: whose reply, which channel and the text. */
  async prepareShare(requester: TeammateRequester, input: Record<string, unknown>) {
    return runAsSystem("prepare a teammate reply share", async () => {
      const parsed = shareTeammateReplyArgs.safeParse(input);
      if (!parsed.success) throw new TeammateRefusal("Name the teammate and the channel.");
      const { userId, botId, threadId } = requester;
      const wanted = parsed.data.teammate.toLocaleLowerCase();
      const answered = (
        await this.deps.prisma.teammateRequest.findMany({
          where: { userId, botId, threadId, reply: { not: null } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: TEAMMATE_LIMITS.recipientsPerRequest * RECENT_REQUESTS,
        })
      ).filter((row) => row.recipientName.toLocaleLowerCase() === wanted);
      const [latest] = answered;
      if (!latest) throw new TeammateRefusal("No recent reply from a teammate by that name.");
      if (
        answered.some(
          (row) => row.requestId === latest.requestId && row.recipient !== latest.recipient,
        )
      )
        throw new TeammateRefusal("Two teammates by that name replied, so neither can be chosen.");
      const { reply, workspace, text } = await this.shared(requester, { id: latest.id });
      const name = parsed.data.channel.replace(/^#/, "").toLocaleLowerCase();
      const [channel, ...others] = (await this.channels(requester, workspace)).filter(
        (row) => row.name.toLocaleLowerCase() === name,
      );
      if (!channel || others.length)
        throw new TeammateRefusal(
          "No single channel by that name. read_teammate_replies lists the channels to share to.",
        );
      return {
        args: {
          replyId: reply.id,
          conversationId: channel.id,
          teammate: reply.recipientName,
          channel: channel.name,
          text,
        },
        summary: {
          title: "Share a private reply in a channel",
          lines: [
            `Reply from: ${reply.recipientName}, sent to you in a direct message`,
            `To: #${channel.name}`,
            "",
            text,
          ],
        },
      };
    });
  }

  /** Posts an approved share, if the reply and the channel are still the requester's to use. */
  async share(
    requester: TeammateRequester,
    approved: { replyId: string; conversationId: string; text: string },
    effectKey: string,
    signal?: AbortSignal,
  ) {
    return runAsSystem("share a teammate reply", async () => {
      const { workspace, text } = await this.shared(requester, { id: approved.replyId });
      const channel = (await this.channels(requester, workspace)).find(
        (row) => row.id === approved.conversationId,
      );
      if (!channel || text !== approved.text)
        throw new TeammateRefusal("That reply can no longer be shared there.");
      try {
        await this.deps.messaging.sendToThread(
          {
            threadId: channel.threadId,
            body: text,
            idempotencyKey: `teammates-share:${effectKey}`,
          },
          this.context(requester, signal),
        );
      } catch (error) {
        getLogger().warn("teammate reply share not confirmed", { error });
        if (refusedBySend(error)) throw new TeammateRefusal("The chat app refused the post.");
        return { error: "Could not confirm the post. Check the channel before trying again." };
      }
      return { shared: true, channel: channel.name };
    });
  }

  /**
   * Takes a direct message that answers a request, before it can reach anyone's bot. True when
   * the message was one.
   */
  async reply(event: MessagingInboundMessage): Promise<boolean> {
    const { provider, workspaceId, from, replyThreadId } = event;
    if (!event.isDirect || !event.installationId || !workspaceId) return false;
    return runAsSystem("receive a teammate reply", async () => {
      const sender = { provider, workspaceId, recipient: from };
      if (!replyThreadId) return this.redirect(event, sender);
      const row = await this.deps.prisma.teammateRequest.findFirst({
        where: { ...sender, handle: replyThreadId },
      });
      if (!row) return false;
      if (event.editId) return true;
      const text = event.content.trim() || (event.attachments?.length ? "[sent a file]" : "");
      const stop = parseMessagingCommand(text) === "stop";
      if (stop) await this.optOut(event, sender);
      const stored = text ? await this.store(row, text) : false;
      if (!stored) {
        if (!stop && row.reply === null)
          await this.notice(event, "That request has closed, so this was not passed on.");
        return true;
      }
      await this.summarizeIfComplete(row.requestId);
      return true;
    });
  }

  /** Keeps a recipient's first answer while the request is still open. */
  private store(row: Row, text: string): Promise<boolean> {
    return this.deps.prisma.$transaction(async (tx) => {
      // One at a time with the other answers and the close, so the last one sees the rest.
      await lock(tx, teammateSummaryJobKey(row.requestId));
      const now = new Date();
      const { count } = await tx.teammateRequest.updateMany({
        where: { id: row.id, reply: null, summarizedAt: null, expiresAt: { gt: now } },
        data: { reply: sliceWellFormed(text, TEAMMATE_LIMITS.replyMaxLength) },
      });
      if (!count) return false;
      const waiting = await tx.teammateRequest.count({
        where: { requestId: row.requestId, status: { in: ["sending", "sent"] }, reply: null },
      });
      if (!waiting)
        await this.deps.jobs.enqueueIn(
          tx,
          teammateSummaryJob(row.requestId, new Date(now.getTime() + SUMMARY_BACKUP_MS)),
        );
      return true;
    });
  }

  /**
   * Someone with no account answering outside the thread would otherwise hear nothing. A linked
   * person's message is left for their own bot, and a link code for linking.
   */
  private async redirect(
    event: MessagingInboundMessage,
    sender: Workspace & { recipient: string },
  ): Promise<boolean> {
    if (normalizeMessagingLinkCode(event.content)) return false;
    const open = await this.deps.prisma.teammateRequest.findFirst({
      where: {
        ...sender,
        status: "sent",
        reply: null,
        summarizedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    if (!open) return false;
    const linked = await this.deps.prisma.messagingIdentity.findUnique({
      where: { provider_address: { provider: event.provider, address: event.from } },
      select: { id: true },
    });
    if (linked) return false;
    if (parseMessagingCommand(event.content.trim()) === "stop") {
      await this.optOut(event, sender);
      return true;
    }
    await this.notice(event, "Reply in the thread above so your answer reaches them.");
    return true;
  }

  private async optOut(
    event: MessagingInboundMessage,
    { provider, workspaceId, recipient }: Workspace & { recipient: string },
  ): Promise<void> {
    await this.deps.prisma.teammateOptOut.createMany({
      data: [{ provider, workspaceId, address: recipient }],
      skipDuplicates: true,
    });
    await this.notice(event, "You will not get these requests again.");
  }

  private async notice(event: MessagingInboundMessage, body: string): Promise<void> {
    await bestEffort(
      "teammate reply notice",
      this.deps.messaging.sendToThread(
        { threadId: event.threadId, body, idempotencyKey: `teammates-notice:${event.handle}` },
        {
          operationId: `teammates-notice:${event.handle}`,
          traceId: event.handle,
          spaceId: event.installationSpaceId ?? "",
          userId: "",
          signal: deadlineSignal(MESSAGING_SEND_TIMEOUT_MS),
        },
      ),
    );
  }

  private async summarizeIfComplete(requestId: string): Promise<void> {
    try {
      await this.summarize(requestId);
    } catch (error) {
      // The request's job is still due, and summarizes it then.
      if (!(error instanceof LeaseHeldError))
        getLogger().warn("teammate summary deferred to its job", { error });
    }
  }

  /**
   * Posts a request's replies to the chat that asked, once: when every recipient has answered,
   * or at its deadline. Later replies are turned away.
   */
  async summarize(requestId: string): Promise<void> {
    await runAsSystem("summarize teammate replies", async () => {
      // Only a finished request takes the lease, so an early look never turns the last one away.
      if (!(await this.close(requestId))) return;
      await withLease(
        this.deps.prisma,
        teammateSummaryJobKey(requestId),
        { ttlMs: SUMMARY_LEASE_MS },
        () => this.post(requestId),
      );
    });
  }

  /** Closes a request that is complete or past its deadline, so no later reply is accepted. */
  private close(requestId: string): Promise<boolean> {
    return this.deps.prisma.$transaction(async (tx) => {
      await lock(tx, teammateSummaryJobKey(requestId));
      const rows = await tx.teammateRequest.findMany({ where: { requestId } });
      const first = rows[0];
      if (!first || rows.some((row) => row.summarizedAt)) return false;
      const waiting = rows.some(
        (row) => (row.status === "sending" || row.status === "sent") && row.reply === null,
      );
      if (waiting && first.expiresAt > new Date()) return false;
      // The epoch reads as expired on every process's clock.
      await tx.teammateRequest.updateMany({
        where: { requestId },
        data: { expiresAt: new Date(0) },
      });
      return true;
    });
  }

  private async post(requestId: string): Promise<void> {
    const rows = await this.rows(requestId);
    const first = rows[0];
    if (!first || rows.some((row) => row.summarizedAt)) return;
    const replies = rows.map(teammateReply);
    const { userId, spaceId, botId, threadId, identityId } = first;
    const summary = replies.some((reply) => reply.state === "answered")
      ? await this.deps
          .summarize({ userId, spaceId, botId }, { question: first.message, replies })
          .catch((error: unknown) => {
            // The replies still reach the person without a summary.
            getLogger().warn("teammate summary failed", { error });
            return undefined;
          })
      : undefined;
    const block: MessageBlock = {
      kind: "teammate_replies",
      ...(summary && { summary }),
      replies,
    };
    const identity =
      identityId &&
      (await this.deps.prisma.messagingIdentity.findFirst({
        where: { id: identityId, userId },
        select: { id: true, provider: true },
      }));
    const outbound =
      identity &&
      this.deps.messaging.platforms().find((p) => p.provider === identity.provider)?.outbound;
    const seq = await this.deps.prisma.$transaction(async (tx) => {
      const claimed = await tx.teammateRequest.updateMany({
        where: { requestId, summarizedAt: null },
        data: { summarizedAt: new Date() },
      });
      if (!claimed.count) return null;
      const message = await createThreadMessageInTransaction(tx, {
        threadId,
        botId,
        role: "bot",
        blocks: [block],
        markUnread: true,
      });
      const event = await appendEventInTransaction(tx, {
        spaceId,
        threadId,
        botId,
        type: "thread.message.created",
        payload: { messageId: message.id, seq: message.seq, role: "bot", blocks: [block] },
      });
      if (identity)
        await this.deps.delivery.recordIn(
          tx,
          { identityId: identity.id },
          splitOutboundBody(outbound || undefined, chatAppSummary(summary, replies)).map(
            (body, index) => ({
              idempotencyKey: `${teammateSummaryJobKey(requestId)}:${index}`,
              kind: "dm",
              identityId: identity.id,
              body,
            }),
          ),
        );
      await this.deps.jobs.cancelIn(tx, teammateSummaryJobKey(requestId));
      return event.seq;
    });
    if (seq === null) return;
    await this.deps.events.notify(threadId, seq);
    if (identity) await this.deps.delivery.send([{ identityId: identity.id }]);
  }

  /** The latest requests made in this chat, with what each teammate answered. */
  async recent(requester: TeammateRequester) {
    return runAsSystem("read teammate replies", async () => {
      const { userId, botId, threadId } = requester;
      const rows = await this.deps.prisma.teammateRequest.findMany({
        where: { userId, botId, threadId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: TEAMMATE_LIMITS.recipientsPerRequest * RECENT_REQUESTS,
      });
      const requests = [...new Set(rows.map((row) => row.requestId))].slice(0, RECENT_REQUESTS);
      const channels = new Set<string>();
      for (const workspace of await this.workspaces(this.deps.prisma, requester))
        for (const { name } of await this.channels(requester, workspace)) channels.add(name);
      return {
        channels: [...channels],
        requests: requests.map((requestId) => {
          const own = rows.filter((row) => row.requestId === requestId);
          return {
            question: own[0]!.message,
            sent_at: own[0]!.createdAt.toISOString(),
            replies: own.map(teammateReply),
          };
        }),
      };
    });
  }
}

const RECENT_REQUESTS = 3;

/** A refusal or a rate limit posted nothing; any other failure may have. */
function refusedBySend(error: unknown): boolean {
  return error instanceof MessagingSendError && (error.permanent || error.retryAfterMs !== null);
}

/** Held until the transaction ends. */
function lock(tx: Prisma.TransactionClient, key: string) {
  return tx.$queryRaw`SELECT clock_timestamp() AS "now"
    FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

function teammateReply(row: Row): Reply {
  const name = row.recipientName;
  if (row.reply !== null) return { name, state: "answered", text: row.reply };
  if (row.status === "failed" || row.status === "refused") return { name, state: "not_sent" };
  // A claim still mid-send at the deadline may have gone out.
  if (row.status === "unknown" || row.status === "sending") return { name, state: "unconfirmed" };
  return { name, state: "no_answer" };
}

const UNANSWERED = {
  no_answer: "No answer",
  not_sent: "Not sent",
  unconfirmed: "Could not confirm it was sent",
} as const;

function chatAppSummary(summary: string | undefined, replies: readonly Reply[]): string {
  const lines = replies.map((reply) =>
    reply.state === "answered"
      ? `${reply.name}:\n> ${(reply.text ?? "").replaceAll("\n", "\n> ")}`
      : `${reply.name}: ${UNANSWERED[reply.state]}`,
  );
  return [...(summary ? [summary] : []), ...lines].join("\n\n");
}
