import { ClientError } from "@rakazo/core";

/** A scoped turn cannot join a run already working or waiting, which would drop its scope. */
export function refuseScopedSteering(pageEdit: unknown, activeRuns: readonly unknown[]) {
  if (pageEdit && activeRuns.length) {
    throw new ClientError("CONFLICT", "The bot is busy. Send the comments when it has finished.");
  }
}
