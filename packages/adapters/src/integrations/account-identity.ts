import type { ManagedConnectorProvider } from "@rakazo/adapter-kit";

export function connectorSupportsIdentityLookup(
  connector: Pick<
    ManagedConnectorProvider,
    "supportsAccountIdentityLookup" | "prepareAccountIdentityLookup" | "connectedAccountIdentity"
  >,
  slug: string,
): boolean {
  if (!connector.prepareAccountIdentityLookup && !connector.connectedAccountIdentity) return false;
  return connector.supportsAccountIdentityLookup
    ? connector.supportsAccountIdentityLookup(slug)
    : true;
}

export function accountIdentityFromResponse(
  status: number,
  identity?: unknown,
): string | undefined {
  if (status === 401 || status === 403 || status === 404) return undefined;
  if (status !== 200) throw new Error(`Mailbox profile lookup returned HTTP ${status}`);
  return typeof identity === "string" ? identity.trim().toLowerCase() || undefined : undefined;
}
