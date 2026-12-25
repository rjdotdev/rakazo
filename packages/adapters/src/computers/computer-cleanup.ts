import path from "node:path";
import type {
  AdapterContext,
  ComputerFileEntry,
  ComputerRef,
  SandboxProvider,
} from "@rakazo/adapter-kit";
import { attachmentComputerPath, isAbortError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { businessChatBots, businessFiles, endedBusinessFiles, parseComputerMode } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import {
  manageComputerWorkspaceDirectories,
  removeDeletedBotWorkspaces,
  withCleanupDeadline,
} from "./computer-workspace.js";
import { normalizeWorkspacePath, resolveBotWorkspacePath } from "./screens/computer-support.js";

type CleanupDeps = { prisma: PrismaClient; sandbox: SandboxProvider };

const COPY_CLEANUP_BUDGET_MS = 20_000;
const COPY_CLEANUP_BATCH = 200;

/**
 * Which of these files on a computer are copies of Business chat files, the one rule for hiding and
 * deleting them. A run names its copy after the file's id; see attachmentComputerPath.
 */
async function businessCopies<T extends { path: string }>(
  prisma: PrismaClient,
  spaceId: string,
  entries: T[],
) {
  const named = entries.map((entry) => {
    const name = path.posix.basename(normalizeWorkspacePath(entry.path));
    return { entry, id: name.split(".")[0]!.toLowerCase() };
  });
  const files = await businessFiles(
    prisma,
    spaceId,
    named.map(({ id }) => id),
  );
  const byId = new Map(files.map((file) => [file.id, file]));
  return named.flatMap(({ entry, id }) => {
    const file = byId.get(id);
    return file ? [{ ...file, entry }] : [];
  });
}

/** Leaves out copies of files from other people's Business chats. */
export async function withoutOthersBusinessCopies<T extends { path: string }>(
  prisma: PrismaClient,
  viewer: { spaceId: string; userId: string },
  entries: T[],
): Promise<T[]> {
  const copies = await businessCopies(prisma, viewer.spaceId, entries);
  const hidden = new Set(
    copies.filter((copy) => copy.memberUserId !== viewer.userId).map((copy) => copy.entry),
  );
  return entries.filter((entry) => !hidden.has(entry));
}

/**
 * Deletes the copies runs made of files from Business chats that no run is working in. It goes by
 * what is on the computer, so a copy left by a crash or a failed delete goes the next time.
 */
export async function removeEndedBusinessCopies(
  deps: CleanupDeps,
  computerId: string,
  computer: ComputerRef,
  context: AdapterContext,
): Promise<void> {
  const { spaceId } = context;
  const botIds = await businessChatBots(deps.prisma, spaceId);
  if (!botIds.length) return;
  const { scope } = await deps.prisma.computer.findUniqueOrThrow({
    where: { id: computerId },
    select: { scope: true },
  });
  const mode = parseComputerMode(scope);
  const folders = new Set(
    botIds.map((botId) => resolveBotWorkspacePath(mode, botId, "attachments")),
  );
  await withCleanupDeadline(context, COPY_CLEANUP_BUDGET_MS, async (cleanup) => {
    const found: ComputerFileEntry[] = [];
    for (const folder of folders) {
      // A bot that was sent no file has no such folder, which providers report as an error.
      const entries = await deps.sandbox.listFiles(computer, folder, cleanup).catch((error) => {
        getLogger().info("computer.attachments_not_listed", { "computer.id": computerId, error });
        return [];
      });
      found.push(...entries);
    }
    const copies = await businessCopies(deps.prisma, spaceId, found);
    // Only the exact name a run writes: the bot may have saved its own file beside it.
    const paths = (await endedBusinessFiles(deps.prisma, spaceId, copies))
      .filter(({ entry, id, mimeType }) =>
        entry.path.endsWith(attachmentComputerPath(id, mimeType)),
      )
      .map(({ entry }) => entry.path);
    for (let start = 0; start < paths.length; start += COPY_CLEANUP_BATCH) {
      cleanup.signal.throwIfAborted();
      await manageComputerWorkspaceDirectories(
        deps.sandbox,
        computer,
        { action: "removeFiles", paths: paths.slice(start, start + COPY_CLEANUP_BATCH) },
        cleanup,
      );
    }
  });
}

function isCancellation(error: unknown, signal: AbortSignal) {
  return (
    error === signal.reason ||
    isAbortError(error) ||
    (error instanceof Error && error.message === "command aborted")
  );
}

/** Removes what deleted bots and ended Business chat runs left while a computer was not running. */
export async function cleanStartedComputer(
  deps: CleanupDeps,
  stored: { id: string; scope: string; spaceId: string },
  computer: ComputerRef,
  context: AdapterContext,
): Promise<void> {
  if (stored.scope === "team") {
    await removeDeletedBotWorkspaces(deps, computer, stored.spaceId, context).catch((error) => {
      // The run's cancellation cut it short; the next boot retries the cleanup.
      if (context.signal.aborted && isCancellation(error, context.signal)) return;
      getLogger().error("team bot folder cleanup", error);
    });
  }
  await bestEffort(
    "remove Business chat files from a computer",
    removeEndedBusinessCopies(deps, stored.id, computer, context),
    context.signal,
  );
}
