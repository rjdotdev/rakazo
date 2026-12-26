import type { AdapterContext, ArtifactStore } from "@rakazo/adapter-kit";
import { storedImageMimeType } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import type { OutboundRow } from "./messaging-outbound-queue.js";
import type { TeamChatReply } from "./team-chat/team-chat-delivery.js";

export function attachmentLoader(
  deps: { prisma: PrismaClient; artifacts: Pick<ArtifactStore, "get"> },
  context: AdapterContext,
  key: string,
  onName: (name: string) => void,
) {
  // The row's file, read from the Space it must belong to: undefined for a text row, null when
  // the file is gone or not in that Space.
  return async (spaceId: string, markdown: boolean | undefined) => {
    const artifactId = fileArtifactId(key);
    if (!artifactId) return undefined;
    const artifact = await deps.prisma.artifact.findFirst({
      where: { id: artifactId, spaceId },
      select: { name: true, mimeType: true, storageKey: true, userId: true },
    });
    if (!artifact) return null;
    onName(markdown ? escapeAttachmentName(artifact.name) : artifact.name);
    const data = await deps.artifacts.get(artifact.storageKey, {
      ...context,
      spaceId,
      userId: artifact.userId,
    });
    // Chat apps know a slide sample only as the picture it is.
    const mimeType = storedImageMimeType(artifact.mimeType) ?? artifact.mimeType;
    return { name: artifact.name, mimeType, data };
  };
}

function escapeAttachmentName(name: string): string {
  // Slack rewrites bare @mentions before rendering Markdown.
  return name
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\`*_~[\]()|:!<>&]/g, "\\$&")
    .replace(/@/g, "&#64;");
}

/** A team-chat reply's files, each its own row after its text, keyed by the artifact it sends. */
export function teamChatFileRows(
  files: TeamChatReply["files"],
  baseKey: string,
  threadId: string,
): OutboundRow[] {
  return files.map(({ messageId, artifactId }) => ({
    idempotencyKey: `${baseKey}:file:${artifactId}`,
    kind: "team",
    threadId,
    body: "",
    sourceMessageId: messageId,
  }));
}

/**
 * The artifact a reply's file row sends, from the end of its key: `msg:<message>:file:<artifact>`
 * in a 1:1 chat, `<reply key>:file:<artifact>` in a team-chat thread.
 */
export function fileArtifactId(idempotencyKey: string): string | null {
  return (
    /^(?:msg|external-message|team-chat-run):[^:]+:file:([^:]+)$/.exec(idempotencyKey)?.[1] ?? null
  );
}
