import type { PullRequestPreviewAnswer, PullRequestRef } from "@rakazo/contracts";
import { pullRequestCacheId } from "@rakazo/contracts";
import type { ResolveHostname } from "../../network/network-address.js";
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
  const limit = createConcurrencyLimiter(
    options.limits?.maxConcurrent ?? DEFAULT_MAX_CONCURRENT,
    options.limits?.maxWaiting ?? DEFAULT_MAX_WAITING,
    options.limits?.maxWaitMs ?? DEFAULT_MAX_WAIT_MS,
  );
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<PullRequestPreviewAnswer>>();
  const providerRateLimitedUntil = new Map<string, number>();

  const remember = (key: string, answer: PullRequestPreviewAnswer, ttlMs: number) => {
    cache.delete(key);
    cache.set(key, { answer, expiresAt: now() + ttlMs });
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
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
        if (limitedUntil > now()) return { preview: null, retry: true };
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
              providerRateLimitedUntil.set(cooldownKey, now() + rateLimitTtlMs);
            }
            return { preview: null, retry: true };
          }
          providerRateLimitedUntil.delete(cooldownKey);
          const answer: PullRequestPreviewAnswer = { preview: result.preview };
          remember(cacheKey, answer, result.preview ? foundTtlMs : missingTtlMs);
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

const BUSY = Symbol("busy");

function createConcurrencyLimiter(maxConcurrent: number, maxWaiting: number, maxWaitMs: number) {
  let active = 0;
  const waiting: Array<{ start: () => void; timer: ReturnType<typeof setTimeout> }> = [];
  const next = () => {
    while (active < maxConcurrent && waiting.length > 0) {
      const item = waiting.shift();
      if (!item) return;
      clearTimeout(item.timer);
      item.start();
    }
  };
  return <T>(run: () => Promise<T>): Promise<T | typeof BUSY> =>
    new Promise((resolve) => {
      const start = () => {
        active += 1;
        run()
          .then(resolve)
          .finally(() => {
            active -= 1;
            next();
          });
      };
      if (active < maxConcurrent) {
        start();
        return;
      }
      if (waiting.length >= maxWaiting) {
        resolve(BUSY);
        return;
      }
      const entry = {
        start,
        timer: setTimeout(() => {
          const index = waiting.indexOf(entry);
          if (index >= 0) waiting.splice(index, 1);
          resolve(BUSY);
        }, maxWaitMs),
      };
      waiting.push(entry);
    });
}
