import type { ArtifactStore, MailProvider } from "@rakazo/adapter-kit";
import { createAdapterContext } from "@rakazo/adapter-kit";
import type { Rfc5322Attachment } from "@rakazo/adapters";
import { BotMailProvider, composeRfc5322Message } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { hasLab, hasNoNulByte } from "@rakazo/contracts";
import { ClientError, sanitizeEmlFilename } from "@rakazo/core";
import { IsolationError, runAsTenant, spacePaused } from "@rakazo/db";
import { bestEffort, getLogger, warnExpectedFailure } from "@rakazo/logging";
import type { Hono } from "hono";
import type { isTrustedOrigin } from "../auth/trusted-origins.js";
import { clientErrorStatus } from "../client-error-status.js";
import { findClientArtifact, isMissingArtifactBlobError } from "../content/artifacts.js";
import { crossSiteCookieGet } from "../http/rpc-route.js";
import type { RouterDeps } from "../router.js";
import { failedOnDatabaseOutage } from "../rpc-errors.js";
import type { RouterContext } from "./context.js";

const MAIL_EML_PATH = "/api/mail/messages/:messageId/eml";
const NO_STORE_HEADERS = { "cache-control": "no-store" };

export function mailRoutes(ctx: RouterContext) {
  const { deps, mailEnabled } = ctx;
  const provider: MailProvider = new BotMailProvider({
    prisma: deps.prisma,
    email: deps.botEmail,
    inboundEmailDomain: deps.env?.inboundEmailDomain,
  });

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
        const result = await provider.setThreadState(context.actor, input);
        await publishMailChange(context.actor.spaceId);
        return result;
      }),
      send: mailEnabled.mail.send.handler(async ({ context, input }) => {
        const result = await provider.send(context.actor, input);
        await publishMailChange(context.actor.spaceId);
        return result;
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

type MailEmlSession = {
  actor: Actor;
  spacePaused?: boolean;
  userLabs?: string[];
};

/**
 * Authorized, read-only GET /api/mail/messages/:messageId/eml?mailboxId=<id> route that exports
 * a single mail message as an RFC 5322 .eml download.
 */
export function mountMailEmlRoute(
  app: Hono,
  deps: {
    prisma: RouterDeps["prisma"];
    artifacts: Pick<ArtifactStore, "get">;
    env?: Pick<NonNullable<RouterDeps["env"]>, "inboundEmailDomain" | "deploymentLabs">;
  },
  authenticate: (request: Request) => Promise<MailEmlSession | null>,
  authEnv: Parameters<typeof isTrustedOrigin>[1],
): void {
  const provider: MailProvider = new BotMailProvider({
    prisma: deps.prisma,
    inboundEmailDomain: deps.env?.inboundEmailDomain,
  });

  app.get(MAIL_EML_PATH, async (c) => {
    const request = c.req.raw;
    if (crossSiteCookieGet(request, authEnv)) {
      return c.json({ error: "Request origin is not allowed." }, 403, NO_STORE_HEADERS);
    }
    try {
      const session = await authenticate(request);
      if (!session) return c.json({ error: "Unauthorized" }, 401, NO_STORE_HEADERS);
      const { actor } = session;
      const paused = session.spacePaused ?? (await spacePaused(deps.prisma, actor.spaceId));
      if (paused) return c.json({ error: "This Space is paused." }, 403, NO_STORE_HEADERS);

      const mailLabEnabled =
        deps.env?.deploymentLabs?.includes("mail") ||
        hasLab(
          session.userLabs !== undefined
            ? session.userLabs
            : (
                await deps.prisma.user.findUnique({
                  where: { id: actor.userId },
                  select: { labs: true },
                })
              )?.labs,
          "mail",
        );
      if (!mailLabEnabled) {
        return c.json({ error: "Mail is not enabled for this account" }, 403, NO_STORE_HEADERS);
      }

      const mailboxId = c.req.query("mailboxId")?.trim() ?? "";
      const messageId = c.req.param("messageId")?.trim() ?? "";
      if (!mailboxId || !messageId || !hasNoNulByte(mailboxId) || !hasNoNulByte(messageId)) {
        return c.json({ error: "Invalid message export request." }, 400, NO_STORE_HEADERS);
      }

      const result = await runAsTenant(actor, async () => {
        const message = await provider.getMessage?.(actor, mailboxId, messageId);
        if (!message) return null;

        const attachments: Rfc5322Attachment[] = [];
        for (const item of message.attachments) {
          if (!item.artifactId) continue;
          let artifact: Awaited<ReturnType<typeof findClientArtifact>>;
          try {
            artifact = await findClientArtifact(deps.prisma, actor, {
              artifactId: item.artifactId,
              botId: mailboxId,
            });
          } catch (error) {
            if (error instanceof IsolationError) {
              warnExpectedFailure("mail eml attachment skipped", error);
              continue;
            }
            throw error;
          }
          try {
            const content = await deps.artifacts.get(
              artifact.storageKey,
              createAdapterContext(actor, mailboxId, `mail-eml:${message.id}`),
            );
            attachments.push({
              filename: item.name || artifact.name,
              mimeType: item.mimeType || artifact.mimeType,
              content,
            });
          } catch (error) {
            if (isMissingArtifactBlobError(error)) {
              warnExpectedFailure("mail eml attachment skipped", error);
              continue;
            }
            throw error;
          }
        }

        const eml = await composeRfc5322Message({
          messageId: message.messageId,
          inReplyTo: message.references.at(-1) ?? null,
          references: message.references,
          fromAddress: message.fromAddress,
          fromName: message.fromName,
          to: message.to,
          cc: message.cc,
          subject: message.subject,
          date: message.receivedAt,
          text: message.text,
          attachments,
        });
        const filename = sanitizeEmlFilename(message.subject, `message-${message.id}`);
        return { eml, filename };
      });

      if (!result) return c.json({ error: "Message not found" }, 404, NO_STORE_HEADERS);

      return new Response(result.eml, {
        status: 200,
        headers: {
          "content-type": "message/rfc822",
          "content-disposition": `attachment; filename="${result.filename}"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
        },
      });
    } catch (error) {
      if (failedOnDatabaseOutage(error)) throw error;
      if (error instanceof IsolationError) {
        return c.json({ error: "Not found" }, 404, NO_STORE_HEADERS);
      }
      if (error instanceof ClientError) {
        warnExpectedFailure("mail eml export refused", error);
        return c.json({ error: error.message }, clientErrorStatus(error.kind), NO_STORE_HEADERS);
      }
      getLogger().error("mail eml export failed", error);
      return c.json({ error: "Email export failed." }, 500, NO_STORE_HEADERS);
    }
  });
}
