import type { ComputerRef } from "@rakazo/adapter-kit";
import { getLogger } from "@rakazo/logging";
import type { RunContext } from "../runs/assembly/run-context.js";
import {
  computerTakesTrustedCas,
  installTrustedCaCertificates,
  loadTrustedCaCertificates,
  recordTrustedCasInstalled,
  trustedCaShellEnvironment,
} from "./trusted-ca-certificates.js";

/**
 * The environment of one shell command on a Linux cloud computer, pointing its TLS clients at the
 * computer owner's trusted CAs when the owner added any. Each computer is set up once per attempt
 * with the list as it was then. A failed setup leaves the command's environment as it was, so
 * nothing more is trusted, and is not tried again in this attempt.
 */
export async function trustedCaEnvironment(
  ctx: RunContext,
  computer: ComputerRef,
  stored: { id: string; userId: string },
  env: Record<string, string>,
): Promise<Record<string, string>> {
  if (!computerTakesTrustedCas(computer.kind)) return env;
  ctx.state.trustedCa ??= new Map();
  const key = `${stored.id}\n${stored.userId}`;
  let folder = ctx.state.trustedCa.get(key);
  if (!folder) {
    folder = (async () => {
      const certificates = await loadTrustedCaCertificates(ctx.deps.prisma, stored.userId);
      if (certificates.length === 0) return undefined;
      const installed = await installTrustedCaCertificates(
        ctx.deps.sandbox,
        computer,
        certificates,
        ctx.context,
      );
      await recordTrustedCasInstalled(ctx.deps.prisma, stored.id);
      return installed;
    })().catch((error: unknown) => {
      ctx.context.signal.throwIfAborted();
      getLogger().warn("trusted CA certificate setup failed", {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return undefined;
    });
    ctx.state.trustedCa.set(key, folder);
  }
  const ready = await folder;
  return ready ? { ...env, ...trustedCaShellEnvironment(ready) } : env;
}
