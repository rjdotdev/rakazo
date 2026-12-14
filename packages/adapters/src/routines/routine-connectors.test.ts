import { describe, expect, it, vi } from "vitest";
import type { McpOAuthSummary } from "../mcp/mcp-oauth.js";
import type { CheckRoutineConnectorsDeps } from "./routine-connectors.js";
import {
  checkRoutineConnectors,
  formatChatMissingConnectorsRefusal,
} from "./routine-connectors.js";

const actor = { spaceId: "space-1", userId: "user-1" };

function makeDeps(
  fixture: {
    catalog?: Array<Record<string, unknown>>;
    connections?: Array<Record<string, unknown>>;
    mcpServers?: Array<Record<string, unknown>>;
    botMcpServers?: Array<{ serverId: string }>;
    oauthSummary?: (server: { id: string; secretId: string | null }) => McpOAuthSummary;
    messaging?: { providers: string[]; linkedBotId?: string };
  } = {},
): CheckRoutineConnectorsDeps {
  const provider = fixture.catalog
    ? { describe: () => ({ id: "composio" }), catalog: vi.fn(async () => fixture.catalog) }
    : null;
  return {
    prisma: {
      space: { findFirst: vi.fn(async () => ({ organizationId: null })) },
      connection: { findMany: vi.fn(async () => fixture.connections ?? []) },
      mcpServer: { findMany: vi.fn(async () => fixture.mcpServers ?? []) },
      botMcpServer: { findMany: vi.fn(async () => fixture.botMcpServers ?? []) },
      capabilityInstall: { findMany: vi.fn(async () => []) },
      messagingIdentity: {
        findFirst: vi.fn(async ({ where }: { where: { botId: string; provider: string } }) =>
          fixture.messaging?.linkedBotId === where.botId &&
          fixture.messaging.providers.includes(where.provider)
            ? { id: "ident-1" }
            : null,
        ),
      },
      externalConversation: { findFirst: vi.fn(async () => null) },
    },
    connectors: { managedProviders: () => (provider ? [provider] : []) },
    mcpOAuth: {
      summaryFor: vi.fn(async (server: { id: string; secretId: string | null }) =>
        fixture.oauthSummary
          ? fixture.oauthSummary(server)
          : {
              status: "none",
              clientId: null,
              authorizationServer: null,
              credential: server.secretId !== null,
              hasBearerToken: false,
              defaultClient: false,
            },
      ),
    },
    ...(fixture.messaging ? { messaging: { providers: fixture.messaging.providers } } : {}),
  } as unknown as CheckRoutineConnectorsDeps;
}

describe("checkRoutineConnectors", () => {
  it("reports connected, pending, needs_reconnect, and missing states across catalog and connections", async () => {
    const deps = makeDeps({
      catalog: [
        {
          connectorId: "composio",
          slug: "gmail",
          name: "Gmail",
          logo: "https://cdn.example/gmail.png",
          connected: true,
          noAuth: false,
        },
        {
          connectorId: "composio",
          slug: "slack",
          name: "Slack",
          logo: "https://cdn.example/slack.png",
          connected: false,
          noAuth: false,
        },
        {
          connectorId: "composio",
          slug: "notion",
          name: "Notion",
          logo: null,
          connected: false,
          noAuth: false,
        },
      ],
      connections: [
        {
          id: "conn-gmail",
          connectorId: "composio",
          provider: "gmail",
          displayName: "Gmail",
          status: "connected",
        },
        {
          id: "conn-slack",
          connectorId: "composio",
          provider: "slack",
          displayName: "Slack",
          status: "error",
        },
        {
          id: "conn-cal",
          connectorId: "composio",
          provider: "google-calendar",
          displayName: "Google Calendar",
          status: "pending",
        },
      ],
    });
    const result = await checkRoutineConnectors(deps, undefined, actor, "bot-1", {
      name: "Daily sync",
      prompt: "Check Gmail and Google Calendar, update Notion, and post to Slack.",
    });
    expect(result.ready).toBe(false);
    expect(result.connectors).toEqual([
      expect.objectContaining({ name: "Gmail", status: "connected", connectTarget: null }),
      expect.objectContaining({ name: "Google Calendar", status: "pending" }),
      expect.objectContaining({
        name: "Slack",
        status: "needs_reconnect",
        connectTarget: {
          kind: "catalog",
          connectorId: "composio",
          provider: "slack",
          reconnectConnectionId: "conn-slack",
        },
      }),
      expect.objectContaining({ name: "Notion", status: "missing" }),
    ]);
  });

  it("checks MCP server assignment, OAuth health, and messaging trigger links", async () => {
    const server = {
      id: "srv-1",
      slug: "build-events",
      name: "Build events",
      transport: "streamable_http",
      endpoint: "https://builds.example/mcp",
      secretId: "sec-1",
      allBots: false,
      enabled: true,
      healthStatus: "ok",
      spaceId: "space-1",
      organizationId: null,
    };
    const watch = {
      kind: "mcp" as const,
      everyMinutes: 15,
      loud: false,
      mcpEvent: { serverId: "srv-1", name: "build.failed", arguments: {} },
    };

    const unassigned = await checkRoutineConnectors(
      makeDeps({ mcpServers: [server] }),
      undefined,
      actor,
      "bot-1",
      { watch },
    );
    expect(unassigned).toMatchObject({
      ready: false,
      connectors: [
        {
          status: "missing",
          connectTarget: { kind: "mcp_server", serverId: "srv-1", needsAssignment: true },
        },
      ],
    });

    const reconnect = await checkRoutineConnectors(
      makeDeps({
        mcpServers: [server],
        botMcpServers: [{ serverId: "srv-1" }],
        oauthSummary: () => ({
          status: "reconnect",
          clientId: "c",
          authorizationServer: "https://auth.example",
          credential: true,
          hasBearerToken: false,
          defaultClient: false,
        }),
      }),
      undefined,
      actor,
      "bot-1",
      { watch },
    );
    expect(reconnect).toMatchObject({ ready: false, connectors: [{ status: "needs_reconnect" }] });

    const linkedMsg = await checkRoutineConnectors(
      makeDeps({ messaging: { providers: ["telegram"], linkedBotId: "bot-1" } }),
      undefined,
      actor,
      "bot-1",
      { messageProvider: "telegram" },
    );
    expect(linkedMsg).toMatchObject({
      ready: true,
      connectors: [{ name: "Telegram", status: "connected" }],
    });
  });
});

describe("formatChatMissingConnectorsRefusal", () => {
  it("guides connect_app for connectable apps and Integrations otherwise", () => {
    const appMsg = formatChatMissingConnectorsRefusal({
      ready: false,
      connectors: [
        {
          key: "app:gmail",
          name: "Gmail",
          logo: null,
          kind: "app",
          status: "missing",
          source: "instruction",
          connectTarget: { kind: "catalog", connectorId: "composio", provider: "gmail" },
        },
      ],
    });
    expect(appMsg).toContain("Gmail");
    expect(appMsg).toContain("connect_app");

    const mcpMsg = formatChatMissingConnectorsRefusal({
      ready: false,
      connectors: [
        {
          key: "mcp_server:srv-1",
          name: "Linear MCP",
          logo: null,
          kind: "mcp_server",
          status: "missing",
          source: "trigger",
          connectTarget: { kind: "mcp_server", serverId: "srv-1", needsAssignment: true },
        },
      ],
    });
    expect(mcpMsg).toContain("Linear MCP");
    expect(mcpMsg).toContain("Integrations");
    expect(mcpMsg).not.toContain("connect_app");
  });
});
