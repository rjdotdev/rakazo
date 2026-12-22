import { describe, expect, it, vi } from "vitest";
import { createPullRequestLookup } from "./github-pull-request.js";

const resolveHostname = async () => [{ address: "93.184.216.34", family: 4 }];
const URL_42 = "https://github.com/acme/app/pull/42";

const payload = {
  title: "Add cards",
  state: "closed",
  merged: true,
  user: { login: "octocat" },
  head: { ref: "feat" },
  base: { ref: "main" },
  additions: 5,
  deletions: 1,
};

describe("createPullRequestLookup", () => {
  it("reads the pinned API anonymously, once for concurrent and repeat lookups", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(payload));
    const lookUp = createPullRequestLookup({ fetch, resolveHostname });
    const [first] = await Promise.all([lookUp(URL_42), lookUp(`${URL_42}#discussion`)]);
    expect(first).toMatchObject({ repository: "acme/app", number: 42, state: "merged" });
    await lookUp(URL_42);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://api.github.com/repos/acme/app/pulls/42");
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
  });

  it("never fetches for anything but a canonical github.com pull request link", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const lookUp = createPullRequestLookup({ fetch, resolveHostname });
    for (const link of [
      "http://github.com/acme/app/pull/42",
      "https://github.com.example.com/acme/app/pull/42",
      "https://user@github.com/acme/app/pull/42",
      "https://github.com:8443/acme/app/pull/42",
      "https://github.com/acme/app/pull/42/files",
      "https://github.com/acme/app/pull/042",
      "https://github.com/acme/app/issues/42",
      "https://github.com/acme/app/pull/4\n2",
      "not a link",
    ]) {
      expect(await lookUp(link)).toBeNull();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers null, and remembers it, when the pull request cannot be read", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("", { status: 403 }));
    const lookUp = createPullRequestLookup({ fetch, resolveHostname });
    expect(await lookUp(URL_42)).toBeNull();
    expect(await lookUp(URL_42)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
