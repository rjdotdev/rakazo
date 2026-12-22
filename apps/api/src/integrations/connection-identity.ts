import type { AdapterContext, ManagedConnectorProvider } from "@rakazo/adapter-kit";
import { connectionOwnerWhere } from "@rakazo/adapters";
import { mapConcurrent } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";

export type AccountIdentityLookup = {
  identity: string | undefined;
  identify: (ref: string) => Promise<string | undefined>;
};

export async function lookupAccountIdentity(
  connector: ManagedConnectorProvider,
  current: { id: string; provider: string },
  accountId: string,
  context: AdapterContext,
): Promise<AccountIdentityLookup | "retry" | undefined> {
  if (!connector.prepareAccountIdentityLookup && !connector.connectedAccountIdentity)
    return undefined;
  try {
    const identify = connector.prepareAccountIdentityLookup
      ? await connector.prepareAccountIdentityLookup(current.provider, context)
      : async (ref: string) => connector.connectedAccountIdentity?.(current.provider, ref, context);
    const identity = await identify(accountId);
    return { identity, identify };
  } catch (error) {
    context.signal.throwIfAborted();
    getLogger().warn("connections.complete could not verify account identity", {
      error,
      connectionId: current.id,
    });
    return "retry" as const;
  }
}

export async function findDuplicateAccount(
  tx: Pick<Prisma.TransactionClient, "connection">,
  connector: ManagedConnectorProvider,
  current: { id: string; connectorId: string; provider: string },
  accountId: string,
  context: AdapterContext,
  resolved?: AccountIdentityLookup,
) {
  if (!resolved && !connector.prepareAccountIdentityLookup && !connector.connectedAccountIdentity)
    return;
  const siblings = await tx.connection.findMany({
    where: {
      ...connectionOwnerWhere(context),
      connectorId: current.connectorId,
      provider: { equals: current.provider, mode: "insensitive" },
      status: "connected",
      id: { not: current.id },
    },
  });
  const candidates = siblings.flatMap((sibling) => {
    const ref = sibling.providerRef;
    return ref && ref !== sibling.provider && ref !== accountId ? [{ sibling, ref }] : [];
  });
  try {
    const lookup =
      resolved ?? (await lookupAccountIdentity(connector, current, accountId, context));
    if (lookup === "retry") return "retry" as const;
    if (!lookup?.identity) return;
    const identities = await mapConcurrent(candidates, 4, async ({ ref }) => lookup.identify(ref));
    return candidates.find((_, index) => identities[index] === lookup.identity)?.sibling;
  } catch (error) {
    context.signal.throwIfAborted();
    getLogger().warn("connections.complete could not verify account identity", {
      error,
      connectionId: current.id,
    });
    return "retry" as const;
  }
}
