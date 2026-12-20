import type { PullRequestPreview, PullRequestRef } from "@rakazo/contracts";
import { GITHUB_PULL_REQUEST_HOST, parsePullRequestUrl } from "@rakazo/contracts";
import * as z from "zod";
import type { ResolveHostname } from "../../../network/network-address.js";
import { fetchSafeHttpRequest } from "../../../web/web-ssrf.js";

const GITHUB_API_ORIGIN = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const GITHUB_API_PORTS = [443] as const;
const MAX_RESPONSE_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 4_000;

export type PullRequestScope = {
  spaceId: string;
  userId: string;
};

export type PullRequestCredential = {
  /** Cache-safe identifier for the credential source (never the secret itself). */
  scope: string;
  token?: string;
};

export type PullRequestFetchResult = {
  preview: PullRequestPreview | null;
  retry?: true;
  rateLimited?: true;
};

type PullRequestProviderContext = {
  fetch?: typeof globalThis.fetch;
  resolveHostname?: ResolveHostname;
  signal?: AbortSignal;
  token?: string;
};

/**
 * Provider-neutral contract for resolving compact pull request card metadata.
 * Add new Git hosts under `packages/adapters/src/providers/pull-request/<id>/`.
 */
export interface PullRequestProvider {
  readonly id: string;
  parseUrl(input: string): PullRequestRef | null;
  fetchPreview(
    ref: PullRequestRef,
    context: PullRequestProviderContext,
  ): Promise<PullRequestFetchResult>;
}

const GitHubPullRequestPayloadSchema = z.object({
  html_url: z.url().optional(),
  title: z.string().min(1),
  state: z.enum(["open", "closed"]),
  draft: z.boolean().optional(),
  merged: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  user: z
    .object({ login: z.string().min(1) })
    .nullable()
    .optional(),
  head: z.object({ ref: z.string().min(1) }),
  base: z.object({ ref: z.string().min(1) }),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});

function githubApiUrl(ref: PullRequestRef): string {
  return `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pulls/${ref.number}`;
}

function isRateLimited(status: number, headers: Headers): boolean {
  return status === 429 || (status === 403 && headers.get("x-ratelimit-remaining") === "0");
}

function resolveStatus(payload: z.infer<typeof GitHubPullRequestPayloadSchema>) {
  if (payload.merged === true || payload.merged_at) return "merged" as const;
  if (payload.state === "closed") return "closed" as const;
  if (payload.draft === true) return "draft" as const;
  return "open" as const;
}

export const githubPullRequestProvider: PullRequestProvider = {
  id: "github",
  parseUrl(input) {
    return parsePullRequestUrl(input, [GITHUB_PULL_REQUEST_HOST]);
  },
  async fetchPreview(ref, context) {
    if (ref.provider !== "github") return { preview: null };
    const headers: Record<string, string> = {
      accept: "application/vnd.github+json",
      "x-github-api-version": GITHUB_API_VERSION,
      ...(context.token ? { authorization: `Bearer ${context.token}` } : {}),
    };
    const response = await fetchSafeHttpRequest(
      githubApiUrl(ref),
      { method: "GET", headers },
      {
        fetch: context.fetch,
        resolveHostname: context.resolveHostname,
        signal: context.signal,
        timeoutMs: FETCH_TIMEOUT_MS,
        maxBytes: MAX_RESPONSE_BYTES,
        allowedPorts: GITHUB_API_PORTS,
      },
    );
    if (isRateLimited(response.status, response.headers)) {
      return { preview: null, retry: true, rateLimited: true };
    }
    if (response.status >= 500) {
      return { preview: null, retry: true };
    }
    if (response.status !== 200 || response.truncated) {
      return { preview: null };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(response.body));
    } catch {
      return { preview: null };
    }
    const parsed = GitHubPullRequestPayloadSchema.safeParse(raw);
    if (!parsed.success) return { preview: null };
    const data = parsed.data;
    return {
      preview: {
        provider: "github",
        url: ref.url,
        repository: ref.repository,
        number: ref.number,
        title: data.title.slice(0, 512),
        status: resolveStatus(data),
        author: (data.user?.login ?? "unknown").slice(0, 128),
        headBranch: data.head.ref.slice(0, 256),
        baseBranch: data.base.ref.slice(0, 256),
        additions: data.additions,
        deletions: data.deletions,
      },
    };
  },
};
