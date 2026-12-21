import { deferred } from "@rakazo/core/test-async";
import { describe, expect, it, vi } from "vitest";
import { githubPullRequestProvider } from "./github/github-pull-request.js";
import { createPullRequestResolver } from "./pull-request-resolver.js";

const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }];
const PR_URL = "https://github.com/acme/app/pull/42";
const SCOPE = { spaceId: "s1", userId: "u1" };

const ghPayload = (overrides: Record<string, unknown> = {}) => ({
  title: "Ship PR cards",
  state: "open",
  draft: false,
  merged: false,
  merged_at: null,
  user: { login: "octocat" },
  head: { ref: "feat" },
  base: { ref: "main" },
  additions: 12,
  deletions: 3,
  ...overrides,
});

describe("githubPullRequestProvider", () => {
  it.each([
    ["open", {}],
    ["draft", { draft: true }],
    ["merged", { state: "closed", merged: true }],
    ["merged", { state: "closed", merged_at: "2026-12-20T00:00:00Z" }],
    ["closed", { state: "closed" }],
  ] as const)(
    "maps %s state and sends manual redirect + bearer auth",
    async (status, overrides) => {
      const fetchMock = vi.fn<typeof fetch>(async () => Response.json(ghPayload(overrides)));
      const ref = githubPullRequestProvider.parseUrl(PR_URL)!;
      const result = await githubPullRequestProvider.fetchPreview(ref, {
        fetch: fetchMock,
        resolveHostname: PUBLIC_DNS,
        token: "gho_test",
      });
      expect(result.preview).toMatchObject({
        provider: "github",
        url: PR_URL,
        repository: "acme/app",
        number: 42,
        status,
        additions: 12,
        deletions: 3,
      });
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe("https://api.github.com/repos/acme/app/pulls/42");
      expect(init?.redirect).toBe("manual");
      expect((init?.headers as Record<string, string>)?.authorization).toBe("Bearer gho_test");
    },
  );

  it("handles fallbacks, rate limits, and 5xx flags", async () => {
    const ref = githubPullRequestProvider.parseUrl(PR_URL)!;
    for (const res of [
      () => new Response("", { status: 404 }),
      () => new Response("", { status: 401 }),
      () => new Response("", { status: 302, headers: { location: "https://evil.example/" } }),
      () => new Response("{bad", { status: 200 }),
      () => Response.json({ title: "incomplete" }),
    ])
      expect(
        await githubPullRequestProvider.fetchPreview(ref, {
          fetch: async () => res(),
          resolveHostname: PUBLIC_DNS,
        }),
      ).toEqual({ preview: null });
    expect(
      await githubPullRequestProvider.fetchPreview(ref, {
        fetch: async () => new Response("", { status: 429 }),
        resolveHostname: PUBLIC_DNS,
      }),
    ).toEqual({ preview: null, retry: true, rateLimited: true });
    expect(
      await githubPullRequestProvider.fetchPreview(ref, {
        fetch: async () =>
          new Response("", { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
        resolveHostname: PUBLIC_DNS,
      }),
    ).toEqual({ preview: null, retry: true, rateLimited: true });
    expect(
      await githubPullRequestProvider.fetchPreview(ref, {
        fetch: async () => new Response("", { status: 500 }),
        resolveHostname: PUBLIC_DNS,
      }),
    ).toEqual({ preview: null, retry: true });
  });
});

describe("createPullRequestResolver", () => {
  it("isolates cache by space, user, and credential revision", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_u, init) =>
      (init?.headers as Record<string, string>)?.authorization === "Bearer tok-a"
        ? Response.json(ghPayload({ title: "Private" }))
        : new Response("", { status: 404 }),
    );
    let rev = 1;
    const resolver = createPullRequestResolver({
      fetch: fetchMock,
      resolveHostname: PUBLIC_DNS,
      resolveCredential: async (s) =>
        s.spaceId === "s1" && s.userId === "u1"
          ? { scope: `mcp:gh:${rev}`, token: rev === 1 ? "tok-a" : "tok-revoked" }
          : { scope: "anon" },
    });
    expect((await resolver.pullRequest(SCOPE, PR_URL)).preview?.title).toBe("Private");
    expect((await resolver.pullRequest(SCOPE, `${PR_URL}/?a=1`)).preview?.title).toBe("Private");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await resolver.pullRequest({ spaceId: "s1", userId: "u2" }, PR_URL)).toEqual({
      preview: null,
    });
    expect(await resolver.pullRequest({ spaceId: "s2", userId: "u1" }, PR_URL)).toEqual({
      preview: null,
    });
    rev = 2;
    expect(await resolver.pullRequest(SCOPE, PR_URL)).toEqual({ preview: null });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("deduplicates in-flight lookups, enforces TTL, and evicts oldest LRU entry", async () => {
    let clock = 1_000;
    const fetchMock = vi.fn<typeof fetch>(async (u) => {
      await Promise.resolve();
      return Response.json(ghPayload({ title: String(u).split("/").pop() }));
    });
    const resolver = createPullRequestResolver({
      fetch: fetchMock,
      resolveHostname: PUBLIC_DNS,
      now: () => clock,
      limits: { foundTtlMs: 1_000, maxEntries: 2 },
    });
    const pr = (n: number) => `https://github.com/acme/app/pull/${n}`;
    const [a, b] = await Promise.all([
      resolver.pullRequest(SCOPE, pr(1)),
      resolver.pullRequest(SCOPE, pr(1)),
    ]);
    expect([a.preview?.title, b.preview?.title, fetchMock.mock.calls.length]).toEqual([
      "1",
      "1",
      1,
    ]);
    await resolver.pullRequest(SCOPE, pr(2));
    await resolver.pullRequest(SCOPE, pr(3));
    await resolver.pullRequest(SCOPE, pr(1));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    clock += 1_500;
    await resolver.pullRequest(SCOPE, pr(1));
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("keeps rate-limit cooldown with remaining retryAfterMs, preserves it across late success, and bounds cooldown entries", async () => {
    let clock = 10_000;
    let rev = "1";
    const slowOk = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const u = String(url);
      if (u.endsWith("/1")) return new Response("", { status: 500 });
      if (u.endsWith("/2")) return Response.json(ghPayload({ title: "OK 2" }));
      if (u.endsWith("/10")) return slowOk.promise;
      return new Response("", { status: 429 });
    });
    const resolver = createPullRequestResolver({
      fetch: fetchMock,
      resolveHostname: PUBLIC_DNS,
      now: () => clock,
      limits: { maxEntries: 2, rateLimitTtlMs: 30_000 },
      resolveCredential: async () => ({ scope: `mcp:gh:${rev}` }),
    });
    const pr = (n: number) => `https://github.com/acme/app/pull/${n}`;
    expect(await resolver.pullRequest(SCOPE, pr(1))).toEqual({ preview: null, retry: true });
    expect((await resolver.pullRequest(SCOPE, pr(2))).preview?.title).toBe("OK 2");
    const slow = resolver.pullRequest(SCOPE, pr(10));
    expect(await resolver.pullRequest(SCOPE, pr(3))).toEqual({
      preview: null,
      retry: true,
      retryAfterMs: 30_000,
    });
    slowOk.resolve(Response.json(ghPayload({ title: "Slow OK" })));
    expect((await slow).preview?.title).toBe("Slow OK");
    clock += 5_000;
    expect(await resolver.pullRequest(SCOPE, pr(4))).toEqual({
      preview: null,
      retry: true,
      retryAfterMs: 25_000,
    });
    const callsAfterHit = fetchMock.mock.calls.length;
    // Fill rev 2, touch rev 1, add rev 3 -> evicts rev 2 while keeping rev 1 active.
    rev = "2";
    await resolver.pullRequest(SCOPE, pr(5));
    rev = "1";
    expect((await resolver.pullRequest(SCOPE, pr(6))).retryAfterMs).toBe(25_000);
    rev = "3";
    await resolver.pullRequest(SCOPE, pr(7));
    rev = "1";
    expect((await resolver.pullRequest(SCOPE, pr(8))).retryAfterMs).toBe(25_000);
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterHit + 2);
    rev = "2";
    await resolver.pullRequest(SCOPE, pr(9));
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterHit + 3);
  });
});
