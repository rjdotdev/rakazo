import type {
  AdapterContext,
  ConnectorCatalogItem,
  ManagedConnectorProvider,
} from "@rakazo/adapter-kit";
import type {
  McpSourcePreset,
  RoutineConnectorCheckResult,
  RoutineConnectorRequirement,
  RoutineWatch,
} from "@rakazo/contracts";
import type { RoutineConnectorCandidate } from "@rakazo/core";
import {
  canonicalConnectorKey,
  deadlineSignal,
  extractRoutineConnectorCandidates,
  featuredConnectorProvidersMatch,
  formatMissingConnectorsMessage,
  hasRoutineConnectorSignal,
  matchConnectedAppCatalog,
  mcpAppLogo,
  mcpSourcePresetsFor,
  messagingProviderName,
  missingRoutineConnectors,
  withAbort,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  connectionIn,
  connectionListIn,
  personalOrOrganizationItemIn,
  runAsSystem,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { mcpPresetCatalogItems } from "../integrations/connect-app.js";
import type { McpOAuthBroker, McpOAuthSummary } from "../mcp/mcp-oauth.js";

export type RoutineConnectorCheckInput = {
  name?: string;
  prompt?: string;
  messageProvider?: string | null;
  watch?: RoutineWatch | null;
};

type RoutineConnectorActor = {
  spaceId: string;
  userId: string;
  organizationId?: string | null;
};

type MessagingCheckSurface = {
  providers?: readonly string[];
  resolveProviders?: () => Promise<readonly string[]>;
  chatApps?: () => readonly string[];
  surface?: {
    platforms?: () => readonly { provider: string }[];
    providers?: readonly string[];
    resolveProviders?: () => Promise<readonly string[]>;
  };
  channelBot?: { botId: string; carries(provider: string): boolean };
};

export interface CheckRoutineConnectorsDeps {
  prisma: PrismaClient;
  connectors?: { managedProviders?(): ManagedConnectorProvider[] };
  mcpOAuth?: Pick<McpOAuthBroker, "summaryFor">;
  mcpSourcePresets?: () => Promise<McpSourcePreset[]>;
  messaging?: MessagingCheckSurface;
  messagingInstallations?: { provider: { provider: string } };
  env?: { webOrigin?: string };
}

type SavedConnection = {
  id: string;
  connectorId: string;
  provider: string;
  displayName: string;
  status: string;
};

type SavedMcpServer = {
  id: string;
  slug: string;
  name: string;
  transport: string;
  endpoint: string | null;
  secretId: string | null;
  allBots: boolean;
  enabled: boolean;
  healthStatus: string;
  spaceId: string | null;
  organizationId?: string | null;
};

type SavedInstall = {
  id: string;
  kind: string;
  name: string;
  source: string;
  secretId: string | null;
  config: unknown;
};

const req = (
  base: Pick<RoutineConnectorRequirement, "key" | "name" | "logo" | "kind" | "source">,
  status: RoutineConnectorRequirement["status"],
  connectTarget: RoutineConnectorRequirement["connectTarget"] = null,
): RoutineConnectorRequirement => ({ ...base, status, connectTarget });

function providersMatch(left: string, right: string): boolean {
  return (
    canonicalConnectorKey(left) === canonicalConnectorKey(right) ||
    featuredConnectorProvidersMatch(left, right)
  );
}

function adapterContextFor(actor: RoutineConnectorActor, signal?: AbortSignal): AdapterContext {
  return {
    operationId: "routines.checkConnectors",
    traceId: "routines.checkConnectors",
    spaceId: actor.spaceId,
    userId: actor.userId,
    ...(actor.organizationId ? { organizationId: actor.organizationId } : {}),
    signal: signal ?? new AbortController().signal,
  };
}

function effectiveMcpOAuthStatus(
  server: Pick<SavedMcpServer, "transport" | "healthStatus">,
  oauth: McpOAuthSummary,
): McpOAuthSummary["status"] {
  if (
    oauth.status === "reconnect" &&
    oauth.hasBearerToken &&
    server.transport !== "stdio" &&
    server.healthStatus === "ok"
  ) {
    return "none";
  }
  return oauth.status;
}

function defaultOAuthSummary(server: Pick<SavedMcpServer, "secretId">): McpOAuthSummary {
  return {
    status: "none",
    clientId: null,
    authorizationServer: null,
    credential: server.secretId !== null,
    hasBearerToken: false,
    defaultClient: false,
  };
}

async function readManagedCatalog(
  deps: Pick<CheckRoutineConnectorsDeps, "connectors">,
  actor: RoutineConnectorActor,
  requestSignal?: AbortSignal,
): Promise<ConnectorCatalogItem[]> {
  const providers = deps.connectors?.managedProviders?.() ?? [];
  if (providers.length === 0) return [];
  const signal = deadlineSignal(3_000, requestSignal);
  const context = adapterContextFor(actor, signal);
  const lists = await Promise.all(
    providers.map(
      async (provider) =>
        (await bestEffort(
          "load managed connector catalog for routine check",
          withAbort(provider.catalog(context), signal),
        )) ?? [],
    ),
  );
  return lists.flat();
}

async function loadState(
  deps: Pick<CheckRoutineConnectorsDeps, "prisma" | "connectors">,
  actor: RoutineConnectorActor,
  botId: string,
  presets: readonly McpSourcePreset[],
  signal?: AbortSignal,
) {
  const hasMcp = typeof deps.prisma.mcpServer?.findMany === "function";
  const hasInstalls = typeof deps.prisma.capabilityInstall?.findMany === "function";
  const [connections, servers, assignments, installs, catalog, presetCatalog] = await Promise.all([
    typeof deps.prisma.connection?.findMany === "function"
      ? (async () =>
          deps.prisma.connection.findMany({
            where:
              typeof deps.prisma.space?.findFirst === "function"
                ? await connectionListIn(deps.prisma, actor)
                : connectionIn(actor),
            select: {
              id: true,
              connectorId: true,
              provider: true,
              displayName: true,
              status: true,
            },
          }))()
      : Promise.resolve([] as SavedConnection[]),
    hasMcp
      ? deps.prisma.mcpServer.findMany({
          where: personalOrOrganizationItemIn(actor),
          select: {
            id: true,
            slug: true,
            name: true,
            transport: true,
            endpoint: true,
            secretId: true,
            allBots: true,
            enabled: true,
            healthStatus: true,
            spaceId: true,
            organizationId: true,
          },
        })
      : Promise.resolve([] as SavedMcpServer[]),
    typeof deps.prisma.botMcpServer?.findMany === "function"
      ? deps.prisma.botMcpServer.findMany({
          where: { spaceId: actor.spaceId, userId: actor.userId, botId },
          select: { serverId: true },
        })
      : Promise.resolve([] as { serverId: string }[]),
    hasInstalls
      ? deps.prisma.capabilityInstall.findMany({
          where: {
            ...personalOrOrganizationItemIn(actor),
            kind: { in: ["mcp", "api", "graphql"] },
          },
          select: { id: true, kind: true, name: true, source: true, secretId: true, config: true },
        })
      : Promise.resolve([] as SavedInstall[]),
    readManagedCatalog(deps, actor, signal),
    hasMcp && hasInstalls && presets.length > 0
      ? mcpPresetCatalogItems(deps.prisma, actor, presets)
      : Promise.resolve([] as ConnectorCatalogItem[]),
  ]);
  return {
    connections,
    servers,
    assignedIds: new Set(assignments.map((row) => row.serverId)),
    installs,
    catalog,
    presetCatalog,
  };
}

async function resolveMessagingProviders(
  messaging: MessagingCheckSurface | undefined,
): Promise<readonly string[]> {
  if (!messaging) return [];
  if (messaging.resolveProviders) return messaging.resolveProviders();
  if (messaging.providers) return messaging.providers;
  if (messaging.surface?.resolveProviders) return messaging.surface.resolveProviders();
  if (messaging.surface?.providers) return messaging.surface.providers;
  if (messaging.surface?.platforms) return messaging.surface.platforms().map((p) => p.provider);
  return messaging.chatApps?.() ?? [];
}

async function checkMessagingProviderStatus(
  deps: Pick<CheckRoutineConnectorsDeps, "prisma" | "messaging" | "messagingInstallations">,
  actor: RoutineConnectorActor,
  botId: string,
  provider: string,
): Promise<RoutineConnectorRequirement["status"]> {
  if (!deps.messaging) return "unavailable";
  if (!(await resolveMessagingProviders(deps.messaging)).includes(provider)) return "unavailable";

  const workspaceProvider = deps.messagingInstallations?.provider.provider;
  const [identity, installations, room] = await Promise.all([
    typeof deps.prisma.messagingIdentity?.findFirst === "function"
      ? runAsSystem("check bot messaging link for routine", () =>
          deps.prisma.messagingIdentity.findFirst({
            where: { userId: actor.userId, botId, provider },
            select: { id: true },
          }),
        )
      : Promise.resolve(null),
    workspaceProvider === provider &&
    typeof deps.prisma.messagingInstallation?.findMany === "function"
      ? runAsSystem("check workspace messaging installation for routine", () =>
          deps.prisma.messagingInstallation.findMany({
            where: { spaceId: actor.spaceId, provider },
            select: { id: true, botId: true },
          }),
        )
      : Promise.resolve([]),
    typeof deps.prisma.externalConversation?.findFirst === "function"
      ? deps.prisma.externalConversation.findFirst({
          where: { spaceId: actor.spaceId, botId, provider },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);

  if (workspaceProvider === provider) {
    return installations.some((inst) => inst.botId === botId) || (installations.length > 0 && room)
      ? "connected"
      : "missing";
  }
  if (
    identity ||
    room ||
    (deps.messaging.channelBot?.botId === botId && deps.messaging.channelBot.carries(provider))
  ) {
    return "connected";
  }
  return "missing";
}

async function resolveMcpServerRequirement(
  server: SavedMcpServer | undefined,
  fallbackName: string,
  source: RoutineConnectorRequirement["source"],
  assignedIds: ReadonlySet<string>,
  actor: RoutineConnectorActor,
  mcpOAuth: Pick<McpOAuthBroker, "summaryFor"> | undefined,
  key: string,
): Promise<RoutineConnectorRequirement> {
  const base = {
    key,
    name: server?.name ?? fallbackName,
    logo: server ? mcpAppLogo(server.endpoint) : null,
    kind: "mcp_server" as const,
    source,
  };
  if (!server?.enabled) return req(base, "missing", { kind: "integrations" });
  const assigned = server.allBots || assignedIds.has(server.id);
  const oauth =
    (mcpOAuth
      ? await bestEffort(
          "read MCP OAuth summary for routine check",
          mcpOAuth.summaryFor(server, actor),
        )
      : undefined) ?? defaultOAuthSummary(server);
  const oauthStatus = effectiveMcpOAuthStatus(server, oauth);
  if (oauthStatus === "reconnect" || server.healthStatus === "error") {
    return req(base, "needs_reconnect", {
      kind: "mcp_server",
      serverId: server.id,
      needsOAuth: oauthStatus === "reconnect" || !oauth.credential,
      needsAssignment: !assigned,
    });
  }
  if (!assigned) {
    return req(base, "missing", {
      kind: "mcp_server",
      serverId: server.id,
      needsAssignment: true,
    });
  }
  return req(base, "connected");
}

async function resolveAppCandidate(
  candidate: Extract<RoutineConnectorCandidate, { kind: "app" }>,
  state: Awaited<ReturnType<typeof loadState>> & {
    actor: RoutineConnectorActor;
    presets: readonly McpSourcePreset[];
    mcpOAuth?: Pick<McpOAuthBroker, "summaryFor">;
  },
): Promise<RoutineConnectorRequirement> {
  const key = `app:${canonicalConnectorKey(candidate.slug)}`;
  const catalogItem =
    matchConnectedAppCatalog(state.catalog, candidate.slug) ??
    matchConnectedAppCatalog(state.catalog, candidate.name);
  const matchingConnections = state.connections.filter(
    (row) => providersMatch(row.provider, candidate.slug) && row.status !== "revoked",
  );
  const preset = state.presets.find(
    (item) => providersMatch(item.id, candidate.slug) || providersMatch(item.name, candidate.name),
  );
  const base = {
    key,
    name: catalogItem?.name ?? preset?.name ?? candidate.name,
    logo: catalogItem?.logo ?? preset?.logo ?? null,
    kind: "app" as const,
    source: candidate.source,
  };

  if (catalogItem?.connected || matchingConnections.some((row) => row.status === "connected")) {
    return req(base, "connected");
  }

  const matchingServer = state.servers.find(
    (server) =>
      providersMatch(server.slug, candidate.slug) ||
      providersMatch(server.name, candidate.name) ||
      (preset?.url != null && server.endpoint === preset.url),
  );
  if (matchingServer) {
    const serverReq = await resolveMcpServerRequirement(
      matchingServer,
      base.name,
      candidate.source,
      state.assignedIds,
      state.actor,
      state.mcpOAuth,
      key,
    );
    return { ...serverReq, name: base.name, logo: base.logo ?? serverReq.logo };
  }

  if (preset && state.presetCatalog.some((entry) => entry.slug === preset.id && entry.connected)) {
    return req({ ...base, kind: "mcp_preset" }, "connected");
  }

  if (state.installs.some((install) => providersMatch(install.name, candidate.name))) {
    return req({ ...base, kind: "install" }, "connected");
  }

  const errored = matchingConnections.find((row) => row.status === "error");
  if (errored) {
    return req(base, "needs_reconnect", {
      kind: "catalog",
      connectorId: errored.connectorId,
      provider: errored.provider,
      reconnectConnectionId: errored.id,
    });
  }
  const pending = matchingConnections.find((row) => row.status === "pending");
  if (pending) {
    return req(base, "pending", {
      kind: "catalog",
      connectorId: pending.connectorId,
      provider: pending.provider,
    });
  }
  if (catalogItem) {
    return req(base, "missing", {
      kind: "catalog",
      connectorId: catalogItem.connectorId,
      provider: catalogItem.slug,
    });
  }
  if (preset) {
    return req({ ...base, kind: "mcp_preset" }, "missing", {
      kind: "mcp_preset",
      presetId: preset.id,
    });
  }
  return req(base, "missing", { kind: "integrations" });
}

/**
 * Inspect a routine draft's triggers and instruction, identify required connectors/integrations,
 * and check their live connection status for the actor and bot.
 */
export async function checkRoutineConnectors(
  deps: CheckRoutineConnectorsDeps,
  mcpOAuth: Pick<McpOAuthBroker, "summaryFor"> | undefined,
  actor: RoutineConnectorActor,
  botId: string,
  input: RoutineConnectorCheckInput,
  requestSignal?: AbortSignal,
): Promise<RoutineConnectorCheckResult> {
  if (!hasRoutineConnectorSignal(input)) return { ready: true, connectors: [] };

  const oauthBroker = mcpOAuth ?? deps.mcpOAuth;
  const configuredProviders =
    deps.connectors?.managedProviders?.().map((provider) => provider.describe().id) ?? [];
  const fallbackPresets = () =>
    mcpSourcePresetsFor(deps.env?.webOrigin || "http://localhost", configuredProviders);
  const presets = deps.mcpSourcePresets
    ? ((await bestEffort("load MCP presets for routine check", deps.mcpSourcePresets())) ??
      fallbackPresets())
    : fallbackPresets();

  const state = await loadState(deps, actor, botId, presets, requestSignal);
  const candidates = extractRoutineConnectorCandidates(input, {
    catalog: state.catalog,
    connections: state.connections.map((row) => ({
      ...row,
      status:
        row.status === "connected" ||
        row.status === "pending" ||
        row.status === "revoked" ||
        row.status === "error"
          ? row.status
          : "error",
    })),
    presets,
    mcpServers: state.servers,
    installs: state.installs,
  });
  if (candidates.length === 0) return { ready: true, connectors: [] };

  const connectors = await Promise.all(
    candidates.map(async (candidate): Promise<RoutineConnectorRequirement> => {
      if (candidate.kind === "messaging") {
        const status = await checkMessagingProviderStatus(deps, actor, botId, candidate.provider);
        return req(
          {
            key: `messaging:${candidate.provider}`,
            name: messagingProviderName(candidate.provider),
            logo: null,
            kind: "messaging",
            source: candidate.source,
          },
          status,
          status === "connected"
            ? null
            : status === "unavailable"
              ? { kind: "integrations" }
              : { kind: "messaging", provider: candidate.provider },
        );
      }
      if (candidate.kind === "mcp_server") {
        const server = candidate.serverId
          ? state.servers.find((item) => item.id === candidate.serverId)
          : state.servers.find(
              (item) =>
                candidate.slug !== undefined &&
                canonicalConnectorKey(item.slug) === canonicalConnectorKey(candidate.slug),
            );
        return resolveMcpServerRequirement(
          server,
          candidate.name ?? "MCP server",
          candidate.source,
          state.assignedIds,
          actor,
          oauthBroker,
          candidate.serverId
            ? `mcp_server:${candidate.serverId}`
            : `mcp_slug:${canonicalConnectorKey(candidate.slug ?? "server")}`,
        );
      }
      if (candidate.kind === "install") {
        const install = state.installs.find((item) => item.id === candidate.installId);
        return req(
          {
            key: `install:${candidate.installId}`,
            name: install?.name ?? candidate.name,
            logo: null,
            kind: "install",
            source: candidate.source,
          },
          install ? "connected" : "missing",
          install ? null : { kind: "integrations" },
        );
      }
      return resolveAppCandidate(candidate, { ...state, actor, presets, mcpOAuth: oauthBroker });
    }),
  );

  return {
    ready: connectors.every((item) => item.status === "connected"),
    connectors,
  };
}

/**
 * Refusal returned to chat schedule tools when a routine requires connectors that are not yet
 * connected, guiding the agent to connect them first before saving.
 */
export function formatChatMissingConnectorsRefusal(
  check: RoutineConnectorCheckResult,
  options?: { canConnectApp?: boolean },
): string | undefined {
  if (check.ready) return undefined;
  const missing = missingRoutineConnectors(check);
  if (missing.length === 0) return undefined;
  const base = formatMissingConnectorsMessage(missing);
  const connectableApps = missing
    .filter(
      (item) =>
        item.status !== "unavailable" &&
        (item.kind === "app" || item.kind === "mcp_preset") &&
        item.connectTarget !== null &&
        item.connectTarget.kind !== "integrations",
    )
    .map((item) => item.name);
  if (connectableApps.length > 0 && options?.canConnectApp !== false) {
    return `${base} Call connect_app for ${connectableApps.join(", ")} first (or guide the user to connect it in Integrations), then retry saving the routine once connected.`;
  }
  return `${base} Guide the user to connect or enable it in Integrations before saving the routine.`;
}
