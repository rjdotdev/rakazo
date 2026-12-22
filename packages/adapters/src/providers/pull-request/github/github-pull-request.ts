import type { PullRequest } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging";
import * as z from "zod";
import { pluginSourceHeaders } from "../../../integrations/plugin-connectors.js";
import type { ResolveHostname } from "../../../network/network-address.js";
import { BUSY, concurrencyLimit } from "../../../web/favicon.js";
import { fetchSafeHttpRequest } from "../../../web/web-ssrf.js";

const CACHE_MS = 5 * 60 * 1000;
const MAX_CACHED = 500;

const PayloadSchema = z.object({
  title: z.string(),
  state: z.enum(["open", "closed"]),
  draft: z.boolean().optional(),
  merged: z.boolean(),
  user: z.object({ login: z.string() }),
  head: z.object({ ref: z.string() }),
  base: z.object({ ref: z.string(), repo: z.object({ private: z.boolean() }) }),
  additions: z.number(),
  deletions: z.number(),
});

/**
 * Looks up the public pull request a link points at. Off without `PLUGIN_GITHUB_TOKEN`; that token
 * may reach private repositories, so only a public one is ever answered. Null for any other link
 * and whenever it cannot be read; answers, misses included, are cached and shared while in flight.
 */
export function createPullRequestLookup(
  options: {
    fetch?: typeof globalThis.fetch;
    resolveHostname?: ResolveHostname;
    token?: string;
  } = {},
) {
  const cache = new Map<string, { answer: Promise<PullRequest | null>; expiresAt: number }>();
  const limit = concurrencyLimit(4, 32, 2_000);

  async function read(owner: string, repo: string, number: number): Promise<PullRequest | null> {
    const url = `https://api.github.com/repos/${owner}/${repo}/pulls/${number}`;
    const authorization = pluginSourceHeaders(url, options.token);
    if (!authorization) return null;
    const response = await fetchSafeHttpRequest(
      url,
      { method: "GET", headers: { accept: "application/vnd.github+json", ...authorization } },
      { ...options, timeoutMs: 4_000, maxBytes: 256 * 1024, allowedPorts: [443] },
    );
    if (response.status !== 200 || response.truncated) return null;
    const data = PayloadSchema.parse(JSON.parse(new TextDecoder().decode(response.body)));
    if (data.base.repo.private) return null;
    return {
      repository: `${owner}/${repo}`,
      number,
      title: data.title,
      state: data.merged ? "merged" : data.state === "open" && data.draft ? "draft" : data.state,
      author: data.user.login,
      headBranch: data.head.ref,
      baseBranch: data.base.ref,
      additions: data.additions,
      deletions: data.deletions,
    };
  }

  return (link: string): Promise<PullRequest | null> => {
    // Only a link already in canonical form: URL parsing would otherwise drop or encode text.
    const url = URL.canParse(link) ? new URL(link) : undefined;
    if (url?.href !== link || !link.startsWith("https://github.com/")) return Promise.resolve(null);
    const [, owner, repo, kind, id, ...rest] = url.pathname.split("/");
    const number = Number(id);
    if (!owner || !repo || kind !== "pull" || rest.length > 0) return Promise.resolve(null);
    if (!Number.isSafeInteger(number) || number < 1 || String(number) !== id) {
      return Promise.resolve(null);
    }
    const key = `${owner}/${repo}/${number}`.toLowerCase();
    const cached = cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.answer;
    const answer = limit(() =>
      bestEffort("look up a pull request", read(owner, repo, number)),
    ).then((result) => {
      if (result !== BUSY) return result ?? null;
      cache.delete(key);
      return null;
    });
    cache.delete(key);
    cache.set(key, { answer, expiresAt: Date.now() + CACHE_MS });
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
    return answer;
  };
}
