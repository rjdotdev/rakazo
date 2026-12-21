import type { PullRequestPreviewAnswer, PullRequestRef } from "@rakazo/contracts";
import { pullRequestCacheId } from "@rakazo/contracts";
import type { ResolveHostname } from "../../network/network-address.js";
import { BUSY, concurrencyLimit } from "../../web/concurrency-limit.js";
import type {
  PullRequestCredential,
  PullRequestFetchResult,
  PullRequestProvider,
  PullRequestScope,
} from "./github/github-pull-request.js";
import { githubPullRequestProvider } from "./github/github-pull-request.js";

const DEFAULT_FOUND_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MISSING_TTL_MS = 60 * 1000;
const DEFAULT_RATE_LIMIT_TTL_MS = 30 * 1000;
const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_MAX_CONCURRENT = 4;
const DEFAULT_MAX_WAITING = 32;
const DEFAULT_MAX_WAIT_MS = 2_000;
const DEFAULT_DEADLINE_MS = 6_000;
const ANONYMOUS_CREDENTIAL: PullRequestCredential = { scope: "anon" };

export type PullRequestResolver = {
  pullRequest(scope: PullRequestScope, input: string): Promise<PullRequestPreviewAnswer>;
};

type PullRequestResolverOptions = {
  providers?: readonly PullRequestProvider[];
  resolveCredential?: (
    scope: PullRequestScope,
    ref: PullRequestRef,
  ) => Promise<PullRequestCredential>;
  fetch?: typeof globalThis.fetch;
  resolveHostname?: ResolveHostname;
  now?: () => number;
  limits?: {
    foundTtlMs?: number;
    missingTtlMs?: number;
    rateLimitTtlMs?: number;
    maxEntries?: number;
    maxConcurrent?: number;
    maxWaiting?: number;
    maxWaitMs?: number;
    deadlineMs?: number;
  };
};

type CacheEntry = {
  answer: PullRequestPreviewAnswer;
  expiresAt: number;
};

/**
 * Resolves pull request previews through registered providers with scope-safe caching.
 * Cache entries are keyed by `spaceId`, `userId`, credential source scope, and normalized PR ref
 * so private repository metadata is never shared across Spaces, users, or revoked connections.
 */
export function createPullRequestResolver(
  options: PullRequestResolverOptions = {},
): PullRequestResolver {
  const providers = options.providers ?? [githubPullRequestProvider];
  const now = options.now ?? Date.now;
  const foundTtlMs = options.limits?.foundTtlMs ?? DEFAULT_FOUND_TTL_MS;
  const missingTtlMs = options.limits?.missingTtlMs ?? DEFAULT_MISSING_TTL_MS;
  const rateLimitTtlMs = options.limits?.rateLimitTtlMs ?? DEFAULT_RATE_LIMIT_TTL_MS;
  const maxEntries = options.limits?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const deadlineMs = options.limits?.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const limit = concurrencyLimit(
    options.limits?.maxConcurrent ?? DEFAULT_MAX_CONCURRENT,
    options.limits?.maxWaiting ?? DEFAULT_MAX_WAITING,
    options.limits?.maxWaitMs ?? DEFAULT_MAX_WAIT_MS,
  );
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<PullRequestPreviewAnswer>>();
  const providerRateLimitedUntil = new Map<string, number>();

  const remember = <V>(map: Map<string, V>, key: string, value: V) => {
    map.delete(key);
    map.set(key, value);
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  const matchProvider = (
    input: string,
  ): { provider: PullRequestProvider; ref: PullRequestRef } | null => {
    for (const provider of providers) {
      const ref = provider.parseUrl(input);
      if (ref) return { provider, ref };
    }
    return null;
  };

  return {
    async pullRequest(scope, input) {
      const match = matchProvider(input);
      if (!match) return { preview: null };
      const { provider, ref } = match;
      let credential = ANONYMOUS_CREDENTIAL;
      if (options.resolveCredential) {
        try {
          credential = await options.resolveCredential(scope, ref);
        } catch {
          credential = ANONYMOUS_CREDENTIAL;
        }
      }
      const cacheKey = JSON.stringify([
        scope.spaceId,
        scope.userId,
        credential.scope,
        pullRequestCacheId(ref),
      ]);
      const cached = cache.get(cacheKey);
      if (cached && cached.expiresAt > now()) {
        cache.delete(cacheKey);
        cache.set(cacheKey, cached);
        return cached.answer;
      }
      const cooldownKey = JSON.stringify([provider.id, credential.scope]);
      const limitedUntil = providerRateLimitedUntil.get(cooldownKey);
      if (limitedUntil !== undefined) {
        const remainingMs = limitedUntil - now();
        if (remainingMs > 0) {
          remember(providerRateLimitedUntil, cooldownKey, limitedUntil);
          return { preview: null, retry: true, retryAfterMs: remainingMs };
        }
        providerRateLimitedUntil.delete(cooldownKey);
      }
      const pending = inFlight.get(cacheKey);
      if (pending) return pending;

      const lookup = limit(async (): Promise<PullRequestFetchResult> => {
        try {
          return await provider.fetchPreview(ref, {
            fetch: options.fetch,
            resolveHostname: options.resolveHostname,
            signal: AbortSignal.timeout(deadlineMs),
            token: credential.token,
          });
        } catch {
          return { preview: null, retry: true };
        }
      })
        .then((result): PullRequestPreviewAnswer => {
          if (result === BUSY) return { preview: null, retry: true };
          if (result.retry) {
            if (result.rateLimited) {
              remember(providerRateLimitedUntil, cooldownKey, now() + rateLimitTtlMs);
              return { preview: null, retry: true, retryAfterMs: rateLimitTtlMs };
            }
            return { preview: null, retry: true };
          }
          const answer: PullRequestPreviewAnswer = { preview: result.preview };
          remember(cache, cacheKey, {
            answer,
            expiresAt: now() + (result.preview ? foundTtlMs : missingTtlMs),
          });
          return answer;
        })
        .finally(() => {
          inFlight.delete(cacheKey);
        });

      inFlight.set(cacheKey, lookup);
      return lookup;
    },
  };
}
