import {
  resolveBotWorkspacePath,
  WorkspacePathError,
  withoutOthersBusinessCopies,
} from "@rakazo/adapters";
import type { Actor, ComputerMode } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";

/** A path the caller typed that leaves the workspace is theirs to fix. */
export function callerWorkspacePath(resolve: () => string): string {
  try {
    return resolve();
  } catch (error) {
    if (error instanceof WorkspacePathError) throw new ClientError("BAD_REQUEST", error.message);
    throw error;
  }
}

/** Where a file the caller may open is stored. */
export async function readableWorkspacePath(
  prisma: PrismaClient,
  actor: Actor,
  mode: ComputerMode,
  botId: string,
  requested: string,
): Promise<string> {
  const path = callerWorkspacePath(() => resolveBotWorkspacePath(mode, botId, requested));
  const [visible] = await withoutOthersBusinessCopies(prisma, actor, [{ path }]);
  if (!visible) throw new ClientError("NOT_FOUND", "file not found");
  return path;
}
