import { createRouterClient } from "@orpc/server";
import { createPullRequestResolver } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { resolvePullRequestCredential } from "./context.js";

const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }];
const PR_URL = "https://github.com/acme/private/pull/42";

type ServerRow = {
  id: string;
  spaceId: string;
  userId: string;
  organizationId: string | null;
  installId: string | null;
  enabled: boolean;
  endpoint: string | null;
  secretId: string | null;
  revision: number;
  updatedAt: Date;
};

function matchesWhere(
  row: ServerRow,
  where: Record<string, unknown>,
  state: {
    allowPersonalMcp: boolean;
    restrictTools: boolean;
    allowedTools: string[];
  },
): boolean {
  if (where.spaceId !== undefined && row.spaceId !== where.spaceId) return false;
  if (where.userId !== undefined && row.userId !== where.userId) return false;
  if (where.organizationId === null && row.organizationId !== null) return false;
  if (
    typeof where.organizationId === "object" &&
    where.organizationId !== null &&
    "not" in where.organizationId &&
    where.organizationId.not === null &&
    row.organizationId === null
  )
    return false;
  if (where.enabled !== undefined && row.enabled !== where.enabled) return false;
  if (
    typeof where.secretId === "object" &&
    where.secretId !== null &&
    "not" in where.secretId &&
    row.secretId === null
  )
    return false;
  if (
    typeof where.endpoint === "object" &&
    where.endpoint !== null &&
    "not" in where.endpoint &&
    row.endpoint === null
  )
    return false;
  if (where.installId === null && row.installId !== null) return false;
  if (typeof where.id === "object" && where.id !== null && "in" in where.id) {
    if (!(where.id.in as string[]).includes(row.id)) return false;
  }
  if (typeof where.installId === "object" && where.installId !== null && "in" in where.installId) {
    if (!row.installId || !(where.installId.in as string[]).includes(row.installId)) return false;
  }
  if (where.user && typeof where.user === "object") {
    if (!state.allowPersonalMcp) return false;
  }
  if (Array.isArray(where.AND)) {
    for (const part of where.AND) {
      if (!matchesWhere(row, part as Record<string, unknown>, state)) return false;
    }
  }
  if (Array.isArray(where.OR)) {
    if (!where.OR.some((part) => matchesWhere(row, part as Record<string, unknown>, state)))
      return false;
  }
  return true;
}

function makePayload(title: string) {
  return {
    title,
    state: "open",
    draft: false,
    merged: false,
    merged_at: null,
    user: { login: "octocat" },
    head: { ref: "feat" },
    base: { ref: "main" },
    additions: 5,
    deletions: 1,
  };
}

describe("links.pullRequest route credential policy", () => {
  it("enforces own-personal enabled, Space tool policy, org policy, actor isolation, and revision rotation", async () => {
    const state = {
      allowPersonalMcp: true,
      restrictTools: false,
      allowedTools: [] as string[],
      servers: [
        {
          id: "gh-1",
          spaceId: "space-1",
          userId: "user-1",
          organizationId: null,
          installId: null,
          enabled: true,
          endpoint: "https://api.githubcopilot.com/mcp/",
          secretId: "sec-1",
          revision: 1,
          updatedAt: new Date(100),
        },
      ] as ServerRow[],
      secrets: new Map<string, { spaceId: string; userId: string; token: string }>([
        ["sec-1", { spaceId: "space-1", userId: "user-1", token: "tok-v1" }],
      ]),
    };

    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const headers = new Headers(init?.headers);
      const auth = headers.get("authorization");
      if (auth === "Bearer tok-v1") return Response.json(makePayload("Private v1"));
      if (auth === "Bearer tok-v2") return Response.json(makePayload("Private v2"));
      return new Response("Not Found", { status: 404 });
    });

    let actor: Actor = {
      spaceId: "space-1",
      userId: "user-1",
      email: "u1@rakazo.test",
      isDeploymentOwner: false,
    };
    const deps = {
      prisma: {
        space: { findUnique: async () => null },
        spacePolicy: {
          findUnique: async () => ({
            modelProvider: null,
            modelId: null,
            membersCreateBots: true,
            restrictTools: state.restrictTools,
            allowedTools: state.allowedTools,
          }),
        },
        mcpServer: {
          findMany: async ({ where }: { where: Record<string, unknown> }) =>
            state.servers.filter((row) => matchesWhere(row, where, state)),
        },
        secret: {
          findFirst: async ({
            where,
          }: {
            where: { id: string; spaceId: string; userId: string };
          }) => {
            const entry = state.secrets.get(where.id);
            if (!entry || entry.spaceId !== where.spaceId || entry.userId !== where.userId)
              return null;
            return { id: where.id, ciphertext: Buffer.from(entry.token) };
          },
        },
      },
      secrets: {
        load: async (ciphertext: Uint8Array) =>
          JSON.stringify({ secret: Buffer.from(ciphertext).toString() }),
      },
      env: { webOrigin: "https://app.rakazo.test" },
    } as unknown as RouterDeps;
    deps.pullRequests = createPullRequestResolver({
      fetch: fetchMock,
      resolveHostname: PUBLIC_DNS,
      resolveCredential: (scope, ref) => resolvePullRequestCredential(deps, scope, ref),
    });

    const router = createRouter(deps);
    const call = () =>
      createRouterClient(router, { context: { actor } }).links.pullRequest({ url: PR_URL });

    expect((await call()).preview?.title).toBe("Private v1");

    // Another actor cannot use user-1's personal credential or cached preview.
    actor = { ...actor, userId: "user-2", email: "u2@rakazo.test" };
    expect(await call()).toEqual({ preview: null });

    // Disabling the server stops sending its token.
    actor = { ...actor, userId: "user-1", email: "u1@rakazo.test" };
    state.servers[0]!.enabled = false;
    expect(await call()).toEqual({ preview: null });

    // Space policy excluding the server blocks credential use even while enabled.
    state.servers[0]!.enabled = true;
    state.restrictTools = true;
    state.allowedTools = [];
    expect(await call()).toEqual({ preview: null });

    // Org policy disabling personal MCP blocks credential use even when Space allows it.
    state.restrictTools = false;
    state.allowPersonalMcp = false;
    expect(await call()).toEqual({ preview: null });

    // Non-GitHub MCP endpoint host is ignored.
    state.allowPersonalMcp = true;
    state.servers[0]!.endpoint = "https://other.example/mcp/";
    expect(await call()).toEqual({ preview: null });

    // Re-enabling and rotating revision refreshes under a new credential cache scope.
    state.servers[0]!.endpoint = "https://api.githubcopilot.com/mcp/";
    state.servers[0]!.revision = 2;
    state.secrets.set("sec-1", { spaceId: "space-1", userId: "user-1", token: "tok-v2" });
    expect((await call()).preview?.title).toBe("Private v2");
  });
});
