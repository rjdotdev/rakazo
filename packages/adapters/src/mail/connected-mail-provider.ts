import type {
  ConnectedApi,
  ConnectedConnector,
  MailActor,
  MailDraft,
  MailListThreadsInput,
  MailMailbox,
  MailProvider,
  MailThreadStateInput,
  ManagedConnectorProvider,
} from "@rakazo/adapter-kit";
import { MAIL_UNREACHABLE } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { allowedConnections, createRowId } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { connectedContext } from "../integrations/connection-context.js";
import { gmailMailbox } from "../providers/mail/gmail/gmail-mailbox.js";
import { outlookMailbox } from "../providers/mail/outlook/outlook-mailbox.js";
import type { ConnectedMailbox } from "./connected-mailbox.js";
import { CONNECTED_THREAD_LIMIT } from "./connected-mailbox.js";

/** How long the mailbox list waits for one account before showing it without its details. */
const OVERVIEW_TIMEOUT_MS = 8_000;

/** The connected apps that are mailboxes, by the connectors that can reach each. */
const MAIL_APPS = {
  gmail: { kind: "gmail", connectors: ["composio", "pipedream"], open: gmailMailbox },
  outlook: { kind: "outlook", connectors: ["composio"], open: outlookMailbox },
} as const;

type ConnectedMailDeps = {
  prisma: PrismaClient;
  connectors: { managed(id: string): ManagedConnectorProvider | undefined };
};

const RECONNECT = "Reconnect this account in Connect apps to see its mail.";

/**
 * Bot mail plus the caller's own connected mailboxes. A connected mailbox is one person's: every
 * call reads their own connection again, so another member, an admin or an organization-shared
 * connection never reaches one.
 */
export class ConnectedMailProvider implements MailProvider {
  readonly id;

  constructor(
    private readonly bot: MailProvider,
    private readonly deps: ConnectedMailDeps,
  ) {
    this.id = bot.id;
  }

  private async owned(actor: MailActor, mailboxId?: string) {
    const rows = await this.deps.prisma.connection.findMany({
      where: {
        spaceId: actor.spaceId,
        userId: actor.userId,
        organizationId: null,
        status: "connected",
        provider: { in: Object.keys(MAIL_APPS) },
        ...(mailboxId ? { id: mailboxId } : {}),
      },
      select: {
        id: true,
        connectorId: true,
        provider: true,
        providerRef: true,
        displayName: true,
      },
      orderBy: { createdAt: "asc" },
    });
    const allowed = await allowedConnections(this.deps.prisma, actor.spaceId, rows);
    return (connectedContext(allowed).connectedConnections ?? []).flatMap((connection) => {
      const app = MAIL_APPS[connection.externalId as keyof typeof MAIL_APPS];
      const identified = connection.providerRef && connection.providerRef !== connection.externalId;
      return identified && app?.connectors.includes(connection.connectorId as never)
        ? [{ connection, app }]
        : [];
    });
  }

  private async open(
    actor: MailActor,
    {
      connection,
      app,
    }: { connection: ConnectedConnector; app: (typeof MAIL_APPS)["gmail" | "outlook"] },
    signal = new AbortController().signal,
  ): Promise<ConnectedMailbox> {
    const connector = this.deps.connectors.managed(connection.connectorId);
    let api: ConnectedApi | undefined;
    try {
      api = await connector?.openApi?.(connection, {
        operationId: createRowId(),
        traceId: createRowId(),
        spaceId: actor.spaceId,
        userId: actor.userId,
        signal,
      });
    } catch (error) {
      throw new ClientError(
        "SERVICE_UNAVAILABLE",
        "The mail service couldn't be reached. Try again.",
        MAIL_UNREACHABLE,
        { cause: error },
      );
    }
    if (!api) throw new ClientError("FORBIDDEN", RECONNECT);
    return app.open(api, connection.id);
  }

  /** The connected mailbox with this id, or undefined when the id is not one of the caller's. */
  private async mailbox(actor: MailActor, mailboxId: string) {
    const [found] = await this.owned(actor, mailboxId);
    return found && this.open(actor, found);
  }

  async listMailboxes(actor: MailActor): Promise<MailMailbox[]> {
    const [bots, connected] = await Promise.all([this.bot.listMailboxes(actor), this.owned(actor)]);
    const mailboxes = await Promise.all(
      connected.map(async (item): Promise<MailMailbox> => {
        const { connection, app } = item;
        // A broken account still lists, so opening it says why; it never takes the others down.
        const overview = await bestEffort(
          "read connected mailbox",
          this.open(actor, item, AbortSignal.timeout(OVERVIEW_TIMEOUT_MS)).then((mailbox) =>
            mailbox.overview(),
          ),
        );
        return {
          id: connection.id,
          provider: app.kind,
          address: overview?.address ?? connection.displayName,
          displayName: connection.displayName,
          unreadCount: overview?.unreadCount ?? 0,
          supportsLabels: false,
        };
      }),
    );
    return [...bots, ...mailboxes];
  }

  async listThreads(actor: MailActor, input: MailListThreadsInput) {
    const mailbox = input.mailboxId && (await this.mailbox(actor, input.mailboxId));
    if (!mailbox) return this.bot.listThreads(actor, input);
    return mailbox.listThreads({
      folder: input.folder,
      search: input.search?.trim() || undefined,
      limit: Math.min(input.limit ?? CONNECTED_THREAD_LIMIT, CONNECTED_THREAD_LIMIT),
    });
  }

  async getThread(actor: MailActor, mailboxId: string, threadId: string) {
    const mailbox = await this.mailbox(actor, mailboxId);
    return mailbox ? mailbox.getThread(threadId) : this.bot.getThread(actor, mailboxId, threadId);
  }

  async setThreadState(actor: MailActor, input: MailThreadStateInput) {
    const mailbox = await this.mailbox(actor, input.mailboxId);
    return mailbox ? mailbox.setThreadState(input) : this.bot.setThreadState(actor, input);
  }

  async send(actor: MailActor, draft: MailDraft) {
    const mailbox = await this.mailbox(actor, draft.mailboxId);
    return mailbox ? mailbox.send(draft) : this.bot.send(actor, draft);
  }

  async getAttachment(
    actor: MailActor,
    input: { mailboxId: string; messageId: string; attachmentId: string },
  ) {
    const mailbox = await this.mailbox(actor, input.mailboxId);
    if (!mailbox) throw new ClientError("NOT_FOUND", "Mailbox not found");
    return mailbox.attachment(input.messageId, input.attachmentId);
  }

  async listLabels(actor: MailActor, mailboxId: string) {
    const [connected] = await this.owned(actor, mailboxId);
    return connected ? [] : this.bot.listLabels(actor, mailboxId);
  }

  // Labels are bot mail's own; the bot provider refuses any id that is not one of the caller's bots.
  createLabel(actor: MailActor, input: Parameters<MailProvider["createLabel"]>[1]) {
    return this.bot.createLabel(actor, input);
  }

  deleteLabel(actor: MailActor, input: Parameters<MailProvider["deleteLabel"]>[1]) {
    return this.bot.deleteLabel(actor, input);
  }

  setThreadLabels(actor: MailActor, input: Parameters<MailProvider["setThreadLabels"]>[1]) {
    return this.bot.setThreadLabels(actor, input);
  }
}
