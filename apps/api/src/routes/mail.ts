import type { MailProvider } from "@rakazo/adapter-kit";
import { BotMailProvider, ConnectedMailProvider } from "@rakazo/adapters";
import { ClientError } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import type { RouterContext } from "./context.js";

export function mailRoutes(ctx: RouterContext) {
  const { deps, mailEnabled } = ctx;
  const provider: MailProvider = new ConnectedMailProvider(
    new BotMailProvider({
      prisma: deps.prisma,
      email: deps.botEmail,
      inboundEmailDomain: deps.env?.inboundEmailDomain,
    }),
    { prisma: deps.prisma, connectors: deps.connectors },
  );

  const publishMailChange = (spaceId: string) =>
    deps.events.publishSpaceChange
      ? bestEffort("publish mail space change", deps.events.publishSpaceChange(spaceId, "mail"))
      : Promise.resolve();

  return {
    mail: {
      mailboxes: mailEnabled.mail.mailboxes.handler(({ context }) =>
        provider.listMailboxes(context.actor),
      ),
      threads: mailEnabled.mail.threads.handler(async ({ context, input }) => {
        const threads = await provider.listThreads(context.actor, {
          mailboxId: input.mailboxId,
          folder: input.folder,
          labelId: input.labelId,
          search: input.search,
          limit: input.limit,
        });
        return { threads };
      }),
      thread: mailEnabled.mail.thread.handler(async ({ context, input }) => {
        const detail = await provider.getThread(context.actor, input.mailboxId, input.threadId);
        if (!detail) throw new ClientError("NOT_FOUND", "Thread not found");
        return detail;
      }),
      setThreadState: mailEnabled.mail.setThreadState.handler(async ({ context, input }) => {
        // A failure can follow a change the provider already made, so it is announced either way.
        try {
          return await provider.setThreadState(context.actor, input);
        } finally {
          await publishMailChange(context.actor.spaceId);
        }
      }),
      send: mailEnabled.mail.send.handler(async ({ context, input }) => {
        // A failure can follow a change the provider already made, so it is announced either way.
        try {
          return await provider.send(context.actor, input);
        } finally {
          await publishMailChange(context.actor.spaceId);
        }
      }),
      attachment: mailEnabled.mail.attachment.handler(({ context, input }) => {
        if (!provider.getAttachment) throw new ClientError("NOT_FOUND", "File not found");
        return provider.getAttachment(context.actor, input);
      }),
      labels: {
        list: mailEnabled.mail.labels.list.handler(({ context, input }) =>
          provider.listLabels(context.actor, input.mailboxId),
        ),
        create: mailEnabled.mail.labels.create.handler(async ({ context, input }) => {
          const created = await provider.createLabel(context.actor, input);
          await publishMailChange(context.actor.spaceId);
          return created;
        }),
        delete: mailEnabled.mail.labels.delete.handler(async ({ context, input }) => {
          await provider.deleteLabel(context.actor, input);
          await publishMailChange(context.actor.spaceId);
          return { ok: true as const };
        }),
        setOnThread: mailEnabled.mail.labels.setOnThread.handler(async ({ context, input }) => {
          const labels = await provider.setThreadLabels(context.actor, input);
          await publishMailChange(context.actor.spaceId);
          return labels;
        }),
      },
    },
  };
}
