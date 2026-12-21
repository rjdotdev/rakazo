import type { PullRequestRef } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { describe, expect, it, vi } from "vitest";
import type { PullRequestProvider } from "./github/github-pull-request.js";
import { githubPullRequestProvider } from "./github/github-pull-request.js";
import { createPullRequestResolver } from "./pull-request-resolver.js";

const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }];
const PR_URL = "https://github.com/acme/app/pull/42";

function ghPayload(overrides: Record<string, unknown> = {}) {
  return {
    title: "Add compact PR link cards",
    state: "open",
    draft: false,
    merged: false,
    merged_at: null,
    user: { login: "octocat" },
    head: { ref: "feat/pr-cards" },
    base: { ref: "main" },
    additions: 120,
    deletions: 18,
    ...overrides,
  };
}

describe("githubPullRequestProvider", () => {
  it.each([
    ["open", { state: "open", draft: false, merged: false }],
    ["draft", { state: "open", draft: true, merged: false }],
    ["merged", { state: "closed", draft: false, merged: true }],
    ["merged", { state: "closed", draft: false, merged_at: "2026-12-20T00:00:00Z" }],
    ["closed", { state: "closed", draft: false, merged: false, merged_at: null }],
  ] as const)("maps GitHub payload state to %s", async (expectedStatus, overrides) => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json(ghPayload(overrides)));
    const ref = githubPullRequestProvider.parseUrl(PR_URL)!;
    const result = await githubPullRequestProvider.fetchPreview(ref, {
      fetch: fetchMock,
      resolveHostname: PUBLIC_DNS,
      token: "gho_test_token",
    });
    expect(result).toEqual({
      preview: {
        provider: "github",
        url: PR_URL,
        repository: "acme/app",
        number: 42,
        title: "Add compact PR link cards",
        status: expectedStatus,
        author: "octocat",
        headBranch: "feat/pr-cards",
        baseBranch: "main",
        additions: 120,
        deletions: 18,
      },
    });
    const [calledUrl, init] = fetchMock.mock.calls[0]!;
    expect(calledUrl).toBe("https://api.github.com/repos/acme/app/pulls/42");
    expect(init?.redirect).toBe("manual");
    expect((init?.headers as Record<string, string>)?.authorization).toBe("Bearer gho_test_token");
  });

  it("falls back cleanly on 404, 401, redirects, and malformed payloads", async () => {
    const ref = githubPullRequestProvider.parseUrl(PR_URL)!;
    for (const response of [
      () => new Response("Not Found", { status: 404 }),
      () => new Response("Unauthorized", { status: 401 }),
      () => new Response("", { status: 302, headers: { location: "https://evil.example/" } }),
      () => new Response("{not json", { status: 200 }),
      () => Response.json({ title: "incomplete" }),
    ]) {
      const result = await githubPullRequestProvider.fetchPreview(ref, {
        fetch: async () => response(),
        resolveHostname: PUBLIC_DNS,
      });
      expect(result).toEqual({ preview: null });
    }
  });

  it("marks 429 and exhausted 403 as rateLimited retryable, and 500 as plain retryable", async () => {
    const ref = githubPullRequestProvider.parseUrl(PR_URL)!;
    const rate429 = await githubPullRequestProvider.fetchPreview(ref, {
      fetch: async () => new Response("Slow down", { status: 429 }),
      resolveHostname: PUBLIC_DNS,
    });
    expect(rate429).toEqual({ preview: null, retry: true, rateLimited: true });

    const rate403 = await githubPullRequestProvider.fetchPreview(ref, {
      fetch: async () =>
        new Response("Limit", { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
      resolveHostname: PUBLIC_DNS,
    });
    expect(rate403).toEqual({ preview: null, retry: true, rateLimited: true });

    const err500 = await githubPullRequestProvider.fetchPreview(ref, {
      fetch: async () => new Response("Boom", { status: 500 }),
      resolveHostname: PUBLIC_DNS,
    });
    expect(err500).toEqual({ preview: null, retry: true });
  });
});

describe("createPullRequestResolver", () => {
  it("isolates cache entries by space, user, and credential revision", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const auth = (init?.headers as Record<string, string>)?.authorization;
      if (auth === "Bearer tok-a") return Response.json(ghPayload({ title: "Private PR" }));
      return new Response("Not Found", { status: 404 });
    });
    let revision = 1;
    const resolver = createPullRequestResolver({
      fetch: fetchMock,
      resolveHostname: PUBLIC_DNS,
      resolveCredential: async (scope) =>
        scope.spaceId === "s1" && scope.userId === "u1"
          ? { scope: `mcp:gh:${revision}`, token: revision === 1 ? "tok-a" : "tok-revoked" }
          : { scope: "anon" },
    });

    const first = await resolver.pullRequest({ spaceId: "s1", userId: "u1" }, PR_URL);
    expect(first.preview?.title).toBe("Private PR");
    const cached = await resolver.pullRequest({ spaceId: "s1", userId: "u1" }, `${PR_URL}/?a=1`);
    expect(cached.preview?.title).toBe("Private PR");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const otherUser = await resolver.pullRequest({ spaceId: "s1", userId: "u2" }, PR_URL);
    expect(otherUser).toEqual({ preview: null });

    const otherSpace = await resolver.pullRequest({ spaceId: "s2", userId: "u1" }, PR_URL);
    expect(otherSpace).toEqual({ preview: null });

    revision = 2;
    const revoked = await resolver.pullRequest({ spaceId: "s1", userId: "u1" }, PR_URL);
    expect(revoked).toEqual({ preview: null });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("deduplicates concurrent requests, enforces TTL, and evicts oldest LRU entry", async () => {
    let clock = 1_000;
    let calls = 0;
    const provider: PullRequestProvider = {
      id: "custom",
      parseUrl(input): PullRequestRef | null {
        if (!input.startsWith("https://git.example.test/org/repo/pull/")) return null;
        const number = Number(input.slice("https://git.example.test/org/repo/pull/".length));
        return {
          provider: "custom",
          host: "git.example.test",
          owner: "org",
          repo: "repo",
          repository: "org/repo",
          number,
          url: input,
        };
      },
      async fetchPreview(ref) {
        calls += 1;
        await Promise.resolve();
        return {
          preview: {
            provider: "custom",
            url: ref.url,
            repository: ref.repository,
            number: ref.number,
            title: `PR ${ref.number}`,
            status: "open",
            author: "dev",
            headBranch: "feat",
            baseBranch: "main",
            additions: 1,
            deletions: 0,
          },
        };
      },
    };
    const resolver = createPullRequestResolver({
      providers: [provider],
      now: () => clock,
      limits: { foundTtlMs: 1_000, maxEntries: 2 },
    });
    const scope = { spaceId: "s1", userId: "u1" };

    const [a, b] = await Promise.all([
      resolver.pullRequest(scope, "https://git.example.test/org/repo/pull/1"),
      resolver.pullRequest(scope, "https://git.example.test/org/repo/pull/1"),
    ]);
    expect(a.preview?.title).toBe("PR 1");
    expect(b.preview?.title).toBe("PR 1");
    expect(calls).toBe(1);

    await resolver.pullRequest(scope, "https://git.example.test/org/repo/pull/2");
    await resolver.pullRequest(scope, "https://git.example.test/org/repo/pull/3");
    await resolver.pullRequest(scope, "https://git.example.test/org/repo/pull/1");
    expect(calls).toBe(4);

    clock += 1_500;
    await resolver.pullRequest(scope, "https://git.example.test/org/repo/pull/1");
    expect(calls).toBe(5);
  });

  it("backs off on rate limit without letting a single 500 block unrelated PRs", async () => {
    let clock = 10_000;
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const target = String(url);
      if (target.endsWith("/1")) return new Response("err", { status: 500 });
      if (target.endsWith("/2")) return Response.json(ghPayload({ title: "OK 2" }));
      if (target.endsWith("/3")) return new Response("limited", { status: 429 });
      return Response.json(ghPayload({ title: "OK 4" }));
    });
    const resolver = createPullRequestResolver({
      fetch: fetchMock,
      resolveHostname: PUBLIC_DNS,
      now: () => clock,
      limits: { rateLimitTtlMs: 30_000 },
    });
    const scope = { spaceId: "s1", userId: "u1" };

    expect(await resolver.pullRequest(scope, "https://github.com/acme/app/pull/1")).toEqual({
      preview: null,
      retry: true,
    });
    expect(
      (await resolver.pullRequest(scope, "https://github.com/acme/app/pull/2")).preview?.title,
    ).toBe("OK 2");

    expect(await resolver.pullRequest(scope, "https://github.com/acme/app/pull/3")).toEqual({
      preview: null,
      retry: true,
      retryAfterMs: 30_000,
    });
    clock += 10_000;
    const countBefore = fetchMock.mock.calls.length;
    expect(await resolver.pullRequest(scope, "https://github.com/acme/app/pull/4")).toEqual({
      preview: null,
      retry: true,
      retryAfterMs: 20_000,
    });
    expect(fetchMock.mock.calls.length).toBe(countBefore);

    clock += 20_001;
    expect(
      (await resolver.pullRequest(scope, "https://github.com/acme/app/pull/4")).preview?.title,
    ).toBe("OK 4");
  });

  it("keeps an active rate-limit cooldown when a slower earlier success resolves afterward", async () => {
    const slowOk = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const target = String(url);
      if (target.endsWith("/10")) return slowOk.promise;
      if (target.endsWith("/11")) return new Response("limited", { status: 429 });
      return Response.json(ghPayload({ title: "Unexpected 12" }));
    });
    const resolver = createPullRequestResolver({
      fetch: fetchMock,
      resolveHostname: PUBLIC_DNS,
      now: () => 50_000,
      limits: { rateLimitTtlMs: 30_000 },
    });
    const scope = { spaceId: "s1", userId: "u1" };

    const first = resolver.pullRequest(scope, "https://github.com/acme/app/pull/10");
    const limited = await resolver.pullRequest(scope, "https://github.com/acme/app/pull/11");
    expect(limited).toEqual({ preview: null, retry: true, retryAfterMs: 30_000 });

    slowOk.resolve(Response.json(ghPayload({ title: "Slow OK" })));
    expect((await first).preview?.title).toBe("Slow OK");

    const callsBefore = fetchMock.mock.calls.length;
    expect(await resolver.pullRequest(scope, "https://github.com/acme/app/pull/12")).toEqual({
      preview: null,
      retry: true,
      retryAfterMs: 30_000,
    });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("bounds rate-limit cooldown entries by maxEntries while preserving recently checked active cooldowns", async () => {
    let clock = 10_000;
    let activeRev = "1";
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("limited", { status: 429 }));
    const resolver = createPullRequestResolver({
      fetch: fetchMock,
      resolveHostname: PUBLIC_DNS,
      now: () => clock,
      limits: { maxEntries: 2, rateLimitTtlMs: 30_000 },
      resolveCredential: async () => ({ scope: `mcp:gh:${activeRev}` }),
    });
    const scope = { spaceId: "s1", userId: "u1" };

    expect(await resolver.pullRequest(scope, PR_URL)).toEqual({
      preview: null,
      retry: true,
      retryAfterMs: 30_000,
    });
    activeRev = "2";
    expect(await resolver.pullRequest(scope, PR_URL)).toEqual({
      preview: null,
      retry: true,
      retryAfterMs: 30_000,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Touch rev 1 while active so rev 2 becomes oldest.
    clock += 5_000;
    activeRev = "1";
    expect(await resolver.pullRequest(scope, PR_URL)).toEqual({
      preview: null,
      retry: true,
      retryAfterMs: 25_000,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Adding rev 3 evicts rev 2, keeping rev 1's active cooldown intact.
    activeRev = "3";
    expect(await resolver.pullRequest(scope, PR_URL)).toEqual({
      preview: null,
      retry: true,
      retryAfterMs: 30_000,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    activeRev = "1";
    expect(await resolver.pullRequest(scope, PR_URL)).toEqual({
      preview: null,
      retry: true,
      retryAfterMs: 25_000,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    activeRev = "2";
    await resolver.pullRequest(scope, PR_URL);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
