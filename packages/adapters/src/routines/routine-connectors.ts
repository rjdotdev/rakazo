import type {
  AdapterContext,
  ConnectorCatalogItem,
  ManagedConnectorProvider,
} from "@rakazo/adapter-kit";
import type { McpSourcePreset, RoutineWatch } from "@rakazo/contracts";
import {
  connectorKindFromToolName,
  deadlineSignal,
  FEATURED_CONNECTOR_ALIASES,
  FEATURED_CONNECTOR_IDS,
  FEATURED_CONNECTOR_LABELS,
  featuredConnectorProvidersMatch,
  matchConnectedAppCatalog,
  matchFeaturedConnectorId,
  mcpSourcePresetsFor,
  messagingProviderName,
  normalizeConnectorKey,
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

type RoutineConnectorCheckInput = {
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

type RoutineConnectorStatus =
  | "connected"
  | "missing"
  | "needs_reconnect"
  | "pending"
  | "unavailable";

type RoutineConnectorRequirement = {
  key: string;
  name: string;
  kind: "app" | "mcp_preset" | "mcp_server" | "install" | "messaging";
  status: RoutineConnectorStatus;
  connectableViaAppTool?: boolean;
};

type RoutineConnectorCheckResult = {
  ready: boolean;
  connectors: RoutineConnectorRequirement[];
};

type Candidate =
  | { kind: "messaging"; provider: string }
  | { kind: "mcp_server"; serverId?: string; slug?: string; name?: string }
  | { kind: "install"; installId: string; name: string }
  | { kind: "app"; slug: string; name: string };

const AMBIGUOUS_WORDS = new Set([
  "agent",
  "arc",
  "bank",
  "bot",
  "box",
  "build",
  "cal",
  "calendar",
  "call",
  "card",
  "chat",
  "close",
  "cloud",
  "code",
  "craft",
  "docs",
  "drive",
  "email",
  "executor",
  "files",
  "form",
  "forms",
  "front",
  "git",
  "home",
  "image",
  "inbox",
  "jam",
  "loom",
  "mail",
  "make",
  "meet",
  "mercury",
  "monday",
  "music",
  "neon",
  "news",
  "notes",
  "otter",
  "page",
  "pages",
  "pay",
  "photo",
  "photos",
  "pitch",
  "plain",
  "prisma",
  "ramp",
  "ray",
  "routine",
  "search",
  "server",
  "sheets",
  "shop",
  "slides",
  "socket",
  "square",
  "store",
  "tasks",
  "team",
  "time",
  "video",
  "voice",
  "web",
  "work",
]);

const STATIC_APPS: readonly { slug: string; name: string; terms: readonly string[] }[] = [
  ...FEATURED_CONNECTOR_IDS.map((id) => ({
    slug: id,
    name: FEATURED_CONNECTOR_LABELS[id],
    terms: FEATURED_CONNECTOR_ALIASES[id],
  })),
  { slug: "google-docs", name: "Google Docs", terms: ["google docs"] },
  { slug: "google-sheets", name: "Google Sheets", terms: ["google sheets"] },
  { slug: "google-slides", name: "Google Slides", terms: ["google slides"] },
  { slug: "github", name: "GitHub", terms: ["github"] },
  { slug: "linear", name: "Linear", terms: ["linear"] },
  { slug: "jira", name: "Jira", terms: ["jira"] },
  { slug: "confluence", name: "Confluence", terms: ["confluence"] },
  { slug: "atlassian", name: "Atlassian", terms: ["atlassian"] },
];

const canonicalKey = (value: string) =>
  matchFeaturedConnectorId(value) ?? normalizeConnectorKey(value);
const providersMatch = (a: string, b: string) =>
  canonicalKey(a) === canonicalKey(b) || featuredConnectorProvidersMatch(a, b);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function matchesTerm(text: string, term: string): boolean {
  const escaped = escapeRe(term.trim());
  if (!escaped) return false;
  return new RegExp(
    "(?<![A-Za-z0-9@._/-])" +
      escaped +
      "(?![A-Za-z0-9_-])|(?<![A-Za-z0-9])@" +
      escaped +
      "(?![A-Za-z0-9_-])",
    "i",
  ).test(text);
}

function matchesDynamicApp(text: string, name: string, site?: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  const words = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  const ambiguous = words.length === 1 && (trimmed.length < 4 || AMBIGUOUS_WORDS.has(words[0]!));
  if (!ambiguous && matchesTerm(text, trimmed)) return true;
  if (new RegExp(`(?<![A-Za-z0-9])@${escapeRe(trimmed)}(?![A-Za-z0-9_-])`, "i").test(text))
    return true;
  if (site) {
    try {
      const host = new URL(site).hostname.replace(/^www\./i, "");
      if (host && matchesTerm(text, host)) return true;
    } catch {
      // Ignore malformed URLs.
    }
  }
  return false;
}

function extractCandidates(
  input: RoutineConnectorCheckInput,
  state: {
    catalog: readonly ConnectorCatalogItem[];
    connections: readonly { provider: string; displayName: string }[];
    presets: readonly McpSourcePreset[];
    servers: readonly { id: string; slug: string; name: string }[];
    installs: readonly { id: string; name: string }[];
  },
): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const add = (key: string, candidate: Candidate) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(candidate);
  };

  const msg = input.messageProvider?.trim().toLowerCase();
  if (msg) {
    add(`messaging:${msg}`, { kind: "messaging", provider: msg });
    seen.add(`app:${canonicalKey(msg)}`);
  }
  if (input.watch?.kind === "mcp" && input.watch.mcpEvent) {
    const srv = state.servers.find((s) => s.id === input.watch?.mcpEvent?.serverId);
    add(`mcp_server:${input.watch.mcpEvent.serverId}`, {
      kind: "mcp_server",
      serverId: input.watch.mcpEvent.serverId,
      slug: srv?.slug,
      name: srv?.name ?? "MCP server",
    });
  }
  if (input.watch?.kind === "tool" && input.watch.tool) {
    const tool = input.watch.tool.trim();
    if (tool.startsWith("mcp__")) {
      const slug = tool.slice(5).split("__")[0]?.trim();
      if (slug) {
        const srv = state.servers.find((s) => canonicalKey(s.slug) === canonicalKey(slug));
        add(srv ? `mcp_server:${srv.id}` : `mcp_slug:${canonicalKey(slug)}`, {
          kind: "mcp_server",
          serverId: srv?.id,
          slug: srv?.slug ?? slug,
          name: srv?.name ?? slug,
        });
      }
    } else if (tool.startsWith("installed__")) {
      const id = tool.slice(11).split("__")[0]?.trim();
      if (id) {
        const inst = state.installs.find((i) => i.id === id);
        add(`install:${id}`, {
          kind: "install",
          installId: id,
          name: inst?.name ?? "Connected API",
        });
      }
    } else {
      const known = [
        ...state.catalog.map((c) => c.slug),
        ...state.connections.map((c) => c.provider),
        ...state.presets.map((p) => p.id),
      ];
      const kind = connectorKindFromToolName(tool, known);
      if (kind && kind !== "mcp" && kind !== "installed") {
        const key = canonicalKey(kind);
        const recognized =
          matchFeaturedConnectorId(kind) !== null ||
          STATIC_APPS.some((a) => canonicalKey(a.slug) === key) ||
          known.some((p) => canonicalKey(p) === key);
        if (recognized) add(`app:${key}`, { kind: "app", slug: kind, name: kind });
      }
    }
  }

  const text = [input.name?.trim(), input.prompt?.trim()].filter(Boolean).join("\n");
  if (!text) return out;

  for (const app of STATIC_APPS) {
    if (app.terms.some((term) => matchesTerm(text, term))) {
      add(`app:${canonicalKey(app.slug)}`, { kind: "app", slug: app.slug, name: app.name });
    }
  }
  for (const preset of state.presets) {
    if (matchesDynamicApp(text, preset.name, preset.site)) {
      add(`app:${canonicalKey(preset.id)}`, { kind: "app", slug: preset.id, name: preset.name });
    }
  }
  for (const item of state.catalog) {
    if (matchesDynamicApp(text, item.name)) {
      add(`app:${canonicalKey(item.slug)}`, { kind: "app", slug: item.slug, name: item.name });
    }
  }
  for (const row of state.connections) {
    if (matchesDynamicApp(text, row.displayName)) {
      add(`app:${canonicalKey(row.provider)}`, {
        kind: "app",
        slug: row.provider,
        name: row.displayName,
      });
    }
  }
  for (const server of state.servers) {
    const key = `app:${canonicalKey(server.slug)}`;
    if (!seen.has(key) && matchesDynamicApp(text, server.name)) {
      add(`mcp_server:${server.id}`, {
        kind: "mcp_server",
        serverId: server.id,
        slug: server.slug,
        name: server.name,
      });
    }
  }
  return out;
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

function defaultOAuthSummary(server: { secretId: string | null }): McpOAuthSummary {
  return {
    status: "none",
    clientId: null,
    authorizationServer: null,
    credential: server.secretId !== null,
    hasBearerToken: false,
    defaultClient: false,
  };
}

async function resolveMessagingStatus(
  deps: Pick<CheckRoutineConnectorsDeps, "prisma" | "messaging" | "messagingInstallations">,
  actor: RoutineConnectorActor,
  botId: string,
  provider: string,
): Promise<RoutineConnectorStatus> {
  if (!deps.messaging) return "unavailable";
  const providers =
    (await deps.messaging.resolveProviders?.()) ??
    deps.messaging.providers ??
    (await deps.messaging.surface?.resolveProviders?.()) ??
    deps.messaging.surface?.providers ??
    deps.messaging.surface?.platforms?.().map((p) => p.provider) ??
    deps.messaging.chatApps?.() ??
    [];
  if (!providers.includes(provider)) return "unavailable";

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
    return installations.some((i) => i.botId === botId) || (installations.length > 0 && room)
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

async function resolveMcpServerStatus(
  server:
    | {
        id: string;
        name: string;
        transport: string;
        secretId: string | null;
        allBots: boolean;
        enabled: boolean;
        healthStatus: string;
      }
    | undefined,
  assignedIds: ReadonlySet<string>,
  actor: RoutineConnectorActor,
  mcpOAuth: Pick<McpOAuthBroker, "summaryFor"> | undefined,
): Promise<RoutineConnectorStatus> {
  if (!server?.enabled) return "missing";
  const oauth =
    (mcpOAuth
      ? await bestEffort(
          "read MCP OAuth summary for routine check",
          mcpOAuth.summaryFor(server as never, actor),
        )
      : undefined) ?? defaultOAuthSummary(server);
  const effective =
    oauth.status === "reconnect" &&
    oauth.hasBearerToken &&
    server.transport !== "stdio" &&
    server.healthStatus === "ok"
      ? "none"
      : oauth.status;
  if (effective === "reconnect" || server.healthStatus === "error") return "needs_reconnect";
  return server.allBots || assignedIds.has(server.id) ? "connected" : "missing";
}

/** Check whether every connector/integration a routine draft needs is connected for this actor and bot. */
export async function checkRoutineConnectors(
  deps: CheckRoutineConnectorsDeps,
  mcpOAuth: Pick<McpOAuthBroker, "summaryFor"> | undefined,
  actor: RoutineConnectorActor,
  botId: string,
  input: RoutineConnectorCheckInput,
  requestSignal?: AbortSignal,
): Promise<RoutineConnectorCheckResult> {
  const hasSignal = Boolean(
    input.name?.trim() ||
      input.prompt?.trim() ||
      input.messageProvider ||
      input.watch?.kind === "mcp" ||
      input.watch?.kind === "tool",
  );
  if (!hasSignal) return { ready: true, connectors: [] };

  const oauthBroker = mcpOAuth ?? deps.mcpOAuth;
  const providers = deps.connectors?.managedProviders?.() ?? [];
  const fallbackPresets = () =>
    mcpSourcePresetsFor(
      deps.env?.webOrigin || "http://localhost",
      providers.map((p) => p.describe().id),
    );
  const presets = deps.mcpSourcePresets
    ? ((await bestEffort("load MCP presets for routine check", deps.mcpSourcePresets())) ??
      fallbackPresets())
    : fallbackPresets();

  const signal = deadlineSignal(3_000, requestSignal);
  const context = adapterContextFor(actor, signal);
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
      : Promise.resolve([]),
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
      : Promise.resolve([]),
    typeof deps.prisma.botMcpServer?.findMany === "function"
      ? deps.prisma.botMcpServer.findMany({
          where: { spaceId: actor.spaceId, userId: actor.userId, botId },
          select: { serverId: true },
        })
      : Promise.resolve([]),
    hasInstalls
      ? deps.prisma.capabilityInstall.findMany({
          where: {
            ...personalOrOrganizationItemIn(actor),
            kind: { in: ["mcp", "api", "graphql"] },
          },
          select: { id: true, kind: true, name: true, source: true, secretId: true, config: true },
        })
      : Promise.resolve([]),
    providers.length > 0
      ? Promise.all(
          providers.map(
            async (p) =>
              (await bestEffort(
                "load managed connector catalog for routine check",
                withAbort(p.catalog(context), signal),
              )) ?? [],
          ),
        ).then((lists) => lists.flat())
      : Promise.resolve([] as ConnectorCatalogItem[]),
    hasMcp && hasInstalls && presets.length > 0
      ? mcpPresetCatalogItems(deps.prisma, actor, presets)
      : Promise.resolve([] as ConnectorCatalogItem[]),
  ]);

  const assignedIds = new Set(assignments.map((row) => row.serverId));
  const candidates = extractCandidates(input, { catalog, connections, presets, servers, installs });
  if (candidates.length === 0) return { ready: true, connectors: [] };

  const connectors = await Promise.all(
    candidates.map(async (candidate): Promise<RoutineConnectorRequirement> => {
      if (candidate.kind === "messaging") {
        const status = await resolveMessagingStatus(deps, actor, botId, candidate.provider);
        return {
          key: `messaging:${candidate.provider}`,
          name: messagingProviderName(candidate.provider),
          kind: "messaging",
          status,
        };
      }
      if (candidate.kind === "mcp_server") {
        const srv = candidate.serverId
          ? servers.find((s) => s.id === candidate.serverId)
          : servers.find(
              (s) =>
                candidate.slug !== undefined &&
                canonicalKey(s.slug) === canonicalKey(candidate.slug),
            );
        const status = await resolveMcpServerStatus(srv, assignedIds, actor, oauthBroker);
        return {
          key: candidate.serverId
            ? `mcp_server:${candidate.serverId}`
            : `mcp_slug:${canonicalKey(candidate.slug ?? "server")}`,
          name: srv?.name ?? candidate.name ?? "MCP server",
          kind: "mcp_server",
          status,
        };
      }
      if (candidate.kind === "install") {
        const inst = installs.find((i) => i.id === candidate.installId);
        return {
          key: `install:${candidate.installId}`,
          name: inst?.name ?? candidate.name,
          kind: "install",
          status: inst ? "connected" : "missing",
        };
      }
      const key = `app:${canonicalKey(candidate.slug)}`;
      const catalogItem =
        matchConnectedAppCatalog(catalog, candidate.slug) ??
        matchConnectedAppCatalog(catalog, candidate.name);
      const matchingConns = connections.filter(
        (r) => providersMatch(r.provider, candidate.slug) && r.status !== "revoked",
      );
      const preset = presets.find(
        (p) => providersMatch(p.id, candidate.slug) || providersMatch(p.name, candidate.name),
      );
      const name = catalogItem?.name ?? preset?.name ?? candidate.name;

      if (catalogItem?.connected || matchingConns.some((r) => r.status === "connected")) {
        return { key, name, kind: "app", status: "connected" };
      }
      const srv = servers.find(
        (s) =>
          providersMatch(s.slug, candidate.slug) ||
          providersMatch(s.name, candidate.name) ||
          (preset?.url != null && s.endpoint === preset.url),
      );
      if (srv) {
        return {
          key,
          name,
          kind: "mcp_server",
          status: await resolveMcpServerStatus(srv, assignedIds, actor, oauthBroker),
        };
      }
      if (preset && presetCatalog.some((e) => e.slug === preset.id && e.connected)) {
        return { key, name, kind: "mcp_preset", status: "connected" };
      }
      if (installs.some((i) => providersMatch(i.name, candidate.name))) {
        return { key, name, kind: "install", status: "connected" };
      }
      if (matchingConns.some((r) => r.status === "error")) {
        return { key, name, kind: "app", status: "needs_reconnect", connectableViaAppTool: true };
      }
      if (matchingConns.some((r) => r.status === "pending")) {
        return { key, name, kind: "app", status: "pending", connectableViaAppTool: true };
      }
      return {
        key,
        name,
        kind: preset && !catalogItem ? "mcp_preset" : "app",
        status: "missing",
        connectableViaAppTool: Boolean(catalogItem || preset),
      };
    }),
  );

  return { ready: connectors.every((c) => c.status === "connected"), connectors };
}

export function formatMissingConnectorsMessage(
  missing: readonly RoutineConnectorRequirement[],
): string {
  const names = missing.map((item) => item.name);
  const list =
    names.length <= 1
      ? (names[0] ?? "required connectors")
      : names.length === 2
        ? `${names[0]} and ${names[1]}`
        : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
  const verb = missing.every((item) => item.status === "needs_reconnect") ? "Reconnect" : "Connect";
  return `${verb} ${list} before saving this active routine.`;
}

export function formatChatMissingConnectorsRefusal(
  check: RoutineConnectorCheckResult,
  options?: { canConnectApp?: boolean },
): string | undefined {
  if (check.ready) return undefined;
  const missing = check.connectors.filter((c) => c.status !== "connected");
  if (missing.length === 0) return undefined;
  const base = formatMissingConnectorsMessage(missing);
  const connectable = missing
    .filter((c) => c.connectableViaAppTool && c.status !== "unavailable")
    .map((c) => c.name);
  if (connectable.length > 0 && options?.canConnectApp !== false) {
    return (
      base +
      " Call connect_app for " +
      connectable.join(", ") +
      " first (or guide the user to connect it in Integrations), then retry saving the routine once connected."
    );
  }
  return `${base} Guide the user to connect or enable it in Integrations before saving the routine.`;
}
