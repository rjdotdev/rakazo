import type { Composio } from "@composio/core";
import type { AdapterContext, ConnectedApi, ConnectedConnector } from "@rakazo/adapter-kit";
import { deadlineSignal, ResponseTooLargeError } from "@rakazo/core";
import {
  CONNECTED_API_MAX_BYTES,
  CONNECTED_API_TIMEOUT_MS,
  connectedApiUrl,
} from "../../../integrations/connected-api.js";
import { composioOwner } from "./composio-account-tools.js";

type ProxyTools = Pick<Composio["tools"], "proxyExecute">;

/** The SDK's tools, while the connection's account is still signed in. */
export function composioSignedInTools<Tools>(
  accountIds: (
    owner: string,
    toolkits: string[],
    statuses: ["ACTIVE"],
    options: { signal: AbortSignal },
  ) => Promise<string[]>,
  tools: () => Promise<Tools>,
) {
  return async (connection: ConnectedConnector, accountId: string, context: AdapterContext) => {
    const owner = composioOwner({ ...context, organizationId: connection.organizationId });
    const options = { signal: context.signal };
    const active = await accountIds(owner, [connection.externalId], ["ACTIVE"], options);
    return active.includes(accountId) ? await tools() : undefined;
  };
}

/** `toolsFor` answers only while the connection's account is still signed in. */
export function composioConnectedApi(
  toolsFor: (
    connection: ConnectedConnector,
    accountId: string,
    context: AdapterContext,
  ) => Promise<ProxyTools | undefined>,
) {
  return async (
    connection: ConnectedConnector,
    context: AdapterContext,
  ): Promise<ConnectedApi | undefined> => {
    const connectedAccountId = connection.providerRef?.trim();
    if (!connectedAccountId) return undefined;
    const tools = await toolsFor(connection, connectedAccountId, context);
    if (!tools) return undefined;
    return async (request) => {
      // The SDK sends a proxied request once, with no retries of its own.
      const response = await tools.proxyExecute(
        {
          endpoint: connectedApiUrl(connection.externalId, request).href,
          method: request.method,
          body: request.body,
          parameters: [
            ...Object.entries(request.query ?? {}).map(([name, value]) => ({
              in: "query" as const,
              name,
              value,
            })),
            ...Object.entries(request.headers ?? {}).map(([name, value]) => ({
              in: "header" as const,
              name,
              value,
            })),
          ],
          connectedAccountId,
        },
        { signal: deadlineSignal(CONNECTED_API_TIMEOUT_MS, context.signal) },
      );
      const maxBytes = request.maxBytes ?? CONNECTED_API_MAX_BYTES;
      // A file handed back as a link instead of data is one too large to pass through.
      if (
        response.binary_data ||
        Buffer.byteLength(JSON.stringify(response.data ?? null)) > maxBytes
      ) {
        throw new ResponseTooLargeError();
      }
      return { status: response.status, data: response.data };
    };
  };
}
