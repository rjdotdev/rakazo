import { createRouterClient } from "@orpc/server";
import { createPullRequestResolver } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { resolvePullRequestCredential } from "./context.js";

const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }];
const PR_URL = "https://github.com/acme/private/pull/42";
const GH_ENDPOINT = "https://api.githubcopilot.com/mcp/";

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
};

function matchesWhere(
  row: ServerRow,
  where: Record<string, unknown>,
  allowPersonalMcp: boolean,
): boolean {
  for (const [key, cond] of Object.entries(where)) {
    if (key === "AND") {
      if (!(cond as Record<string, unknown>[]).every((p) => matchesWhere(row, p, allowPersonalMcp)))
        return false;
    } else if (key === "OR") {
      if (!(cond as Record<string, unknown>[]).some((p) => matchesWhere(row, p, allowPersonalMcp)))
        return false;
    } else if (key === "user") {
      if (!allowPersonalMcp) return false;
    } else if (cond && typeof cond === "object" && "not" in cond) {
      if (row[key as keyof ServerRow] === cond.not) return false;
    } else if (cond && typeof cond === "object" && "in" in cond) {
      if (!(cond.in as unknown[]).includes(row[key as keyof ServerRow])) return false;
    } else if (row[key as keyof ServerRow] !== cond) return false;
  }
  return true;
}

describe("links.pullRequest route credential policy", () => {
  it("enforces own-personal enabled, Space/org policy, actor isolation, host check, and revision rotation", async () => {
    const state = {
      allowPersonalMcp: true,
      restrictTools: false,
      allowedTools: [] as string[],
      server: {
        id: "gh-1",
        spaceId: "space-1",
        userId: "user-1",
        organizationId: null,
        installId: null,
        enabled: true,
        endpoint: GH_ENDPOINT,
        secretId: "sec-1",
        revision: 1,
      } as ServerRow,
      secret: { spaceId: "space-1", userId: "user-1", token: "tok-v1" },
    };
    const fetchMock = vi.fn<typeof fetch>(async (_u, init) => {
      const auth = new Headers(init?.headers).get("authorization");
      const title =
        auth === "Bearer tok-v1" ? "Private v1" : auth === "Bearer tok-v2" ? "Private v2" : null;
      if (!title) return new Response("Not Found", { status: 404 });
      return Response.json({
        title,
        state: "open",
        user: { login: "octocat" },
        head: { ref: "feat" },
        base: { ref: "main" },
        additions: 5,
        deletions: 1,
      });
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
            matchesWhere(state.server, where, state.allowPersonalMcp) ? [state.server] : [],
        },
        secret: {
          findFirst: async ({
            where,
          }: {
            where: { id: string; spaceId: string; userId: string };
          }) =>
            state.secret.spaceId === where.spaceId && state.secret.userId === where.userId
              ? { id: where.id, ciphertext: Buffer.from(state.secret.token) }
              : null,
        },
      },
      secrets: {
        load: async (bytes: Uint8Array) =>
          JSON.stringify({ secret: Buffer.from(bytes).toString() }),
      },
      env: { webOrigin: "https://app.rakazo.test" },
    } as unknown as RouterDeps;
    deps.pullRequests = createPullRequestResolver({
      fetch: fetchMock,
      resolveHostname: PUBLIC_DNS,
      resolveCredential: (s, r) => resolvePullRequestCredential(deps, s, r),
    });
    const router = createRouter(deps);
    const call = () =>
      createRouterClient(router, { context: { actor } }).links.pullRequest({ url: PR_URL });

    expect((await call()).preview?.title).toBe("Private v1");
    actor = { ...actor, userId: "user-2", email: "u2@rakazo.test" };
    expect(await call()).toEqual({ preview: null });
    actor = { ...actor, userId: "user-1", email: "u1@rakazo.test" };
    for (const mutate of [
      () => {
        state.server.enabled = false;
      },
      () => {
        state.server.enabled = true;
        state.restrictTools = true;
      },
      () => {
        state.restrictTools = false;
        state.allowPersonalMcp = false;
      },
      () => {
        state.allowPersonalMcp = true;
        state.server.endpoint = "https://other.example/mcp/";
      },
    ]) {
      mutate();
      expect(await call()).toEqual({ preview: null });
    }
    state.server.endpoint = GH_ENDPOINT;
    state.server.revision = 2;
    state.secret.token = "tok-v2";
    expect((await call()).preview?.title).toBe("Private v2");
  });
});
