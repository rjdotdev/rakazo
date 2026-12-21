import { describe, expect, it } from "vitest";
import type { PullRequestHostDescriptor } from "./pull-request-card.js";
import {
  parsePullRequestUrl,
  pullRequestCacheId,
  solePullRequestUrl,
} from "./pull-request-card.js";

describe("pull-request-card", () => {
  it("parses valid GitHub PR URLs canonically and normalizes cache ids", () => {
    expect(
      parsePullRequestUrl("https://GITHUB.COM/org/repo.js/pull/7/?diff=unified#discussion_r1"),
    ).toEqual({
      provider: "github",
      host: "github.com",
      owner: "org",
      repo: "repo.js",
      repository: "org/repo.js",
      number: 7,
      url: "https://github.com/org/repo.js/pull/7",
    });
    const a = parsePullRequestUrl("https://github.com/Acme/App/pull/9")!;
    const b = parsePullRequestUrl("https://github.com/acme/app/pull/9/")!;
    expect(pullRequestCacheId(a)).toBe(pullRequestCacheId(b));
  });

  it("rejects non-PR, sub-page, non-canonical, insecure, and credentialed URLs", () => {
    const rejected = [
      "",
      "not a url",
      "http://github.com/acme/app/pull/42",
      "https://user:pass@github.com/acme/app/pull/42",
      "https://github.com:8443/acme/app/pull/42",
      "https://github.com/acme/app/issues/42",
      "https://github.com/acme/app/pull/42/files",
      "https://github.com/acme/app/pull/0",
      "https://github.com/acme/app/pull/042",
      "https://github.com/acme/app/pull/+42",
      "https://github.com/acme/app/pull/1e2",
      "https://github.com/acme/app/pull/42.0",
      "https://github.com/acme/app/pull/0x10",
      "https://github.com/acme/app/pull/abc",
      "https://github.com/acme/app/pull/-5",
      "https://github.com/acme/app/pull/42a",
      "https://github.com/../app/pull/42",
      "https://evil.example/acme/app/pull/42",
    ];
    for (const url of rejected) expect(parsePullRequestUrl(url), url).toBeNull();
  });

  it("supports custom host descriptors and sole-URL matching", () => {
    const custom: PullRequestHostDescriptor = {
      provider: "codeberg",
      hosts: ["codeberg.org"],
      parsePath(url, host) {
        const [owner, repo, kind, raw, extra] = url.pathname.slice(1).split("/");
        const number = Number(raw);
        if (
          extra ||
          kind !== "pulls" ||
          !owner ||
          !repo ||
          !Number.isInteger(number) ||
          number <= 0
        )
          return null;
        return {
          provider: "codeberg",
          host,
          owner,
          repo,
          repository: `${owner}/${repo}`,
          number,
          url: `https://${host}/${owner}/${repo}/pulls/${number}`,
        };
      },
    };
    expect(parsePullRequestUrl("https://codeberg.org/team/repo/pulls/12", [custom])?.number).toBe(
      12,
    );
    expect(solePullRequestUrl("  https://github.com/acme/app/pull/10  ")?.number).toBe(10);
    expect(solePullRequestUrl("See https://github.com/acme/app/pull/10")).toBeNull();
    expect(solePullRequestUrl("https://github.com/acme/app/pull/10\nmore")).toBeNull();
  });
});
