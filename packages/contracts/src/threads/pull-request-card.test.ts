import { describe, expect, it } from "vitest";
import type { PullRequestHostDescriptor } from "./pull-request-card.js";
import {
  parsePullRequestUrl,
  pullRequestCacheId,
  solePullRequestUrl,
} from "./pull-request-card.js";

describe("parsePullRequestUrl", () => {
  it("parses valid GitHub pull request URLs and strips query/hash/trailing slash", () => {
    expect(parsePullRequestUrl("https://github.com/Acme/Web-App/pull/42")).toEqual({
      provider: "github",
      host: "github.com",
      owner: "Acme",
      repo: "Web-App",
      repository: "Acme/Web-App",
      number: 42,
      url: "https://github.com/Acme/Web-App/pull/42",
    });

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
  });

  it("rejects non-PR, sub-page, malformed, insecure, and credentialed URLs", () => {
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
    for (const url of rejected) {
      expect(parsePullRequestUrl(url), url).toBeNull();
    }
  });

  it("supports custom provider-neutral host descriptors", () => {
    const custom: PullRequestHostDescriptor = {
      provider: "codeberg",
      hosts: ["codeberg.org"],
      parsePath(url, host) {
        const parts = url.pathname.slice(1).split("/");
        if (parts.length !== 4 || parts[2] !== "pulls") return null;
        const number = Number(parts[3]);
        if (!parts[0] || !parts[1] || !Number.isInteger(number) || number <= 0) return null;
        return {
          provider: "codeberg",
          host,
          owner: parts[0],
          repo: parts[1],
          repository: `${parts[0]}/${parts[1]}`,
          number,
          url: `https://${host}/${parts[0]}/${parts[1]}/pulls/${number}`,
        };
      },
    };
    expect(parsePullRequestUrl("https://codeberg.org/team/repo/pulls/12", [custom])).toEqual({
      provider: "codeberg",
      host: "codeberg.org",
      owner: "team",
      repo: "repo",
      repository: "team/repo",
      number: 12,
      url: "https://codeberg.org/team/repo/pulls/12",
    });
  });

  it("normalizes cache IDs case-insensitively", () => {
    const a = parsePullRequestUrl("https://github.com/Acme/App/pull/9")!;
    const b = parsePullRequestUrl("https://github.com/acme/app/pull/9/")!;
    expect(pullRequestCacheId(a)).toBe(pullRequestCacheId(b));
  });
});

describe("solePullRequestUrl", () => {
  it("matches only when the whole text is one PR link", () => {
    expect(solePullRequestUrl("  https://github.com/acme/app/pull/10  ")?.number).toBe(10);
    expect(solePullRequestUrl("See https://github.com/acme/app/pull/10")).toBeNull();
    expect(solePullRequestUrl("https://github.com/acme/app/pull/10\nmore")).toBeNull();
    expect(solePullRequestUrl("https://github.com/acme/app/issues/10")).toBeNull();
  });
});
