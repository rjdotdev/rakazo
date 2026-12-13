import { ipVersion, isCloudMetadataHost, isLoopbackHost, normalizeHost } from "@rakazo/contracts";
import { hostSite, isPublicSuffix } from "@rakazo/core/egress";
import { pageUrlOrigin } from "../bot-secret-destination.js";

const SITE_MAX_LENGTH = 2048;
const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:/i;
const BARE_HOST_WITH_PORT = /^[^\s/?#@\\*]+:\d{1,5}$/;
const KNOWN_NON_HOST_SCHEME = /^(?:http|https|javascript|data|blob|file|mailto):/i;

function canonicalHttpsOrigin(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:") return undefined;
  if (url.username || url.password) return undefined;
  const host = url.hostname;
  if (!host || host.includes("*") || host.startsWith(".") || host.includes("..")) return undefined;
  const cleanHost = host.endsWith(".") ? host.slice(0, -1) : host;
  if (!cleanHost) return undefined;
  if (isCloudMetadataHost(cleanHost)) return undefined;
  if (isPublicSuffix(cleanHost) && !isLoopbackHost(cleanHost)) return undefined;
  if (cleanHost === host) return url.origin;
  const normalized = new URL(url.origin);
  normalized.hostname = cleanHost;
  return normalized.origin;
}

/**
 * Normalizes a site URL or bare domain for existing-account lookup.
 * Only HTTPS origins are accepted; plain HTTP, userinfo, wildcards, cloud metadata hosts and bare
 * public suffixes return undefined.
 */
export function normalizeSiteAccountOrigin(site: string): string | undefined {
  const trimmed = site.trim();
  if (!trimmed || trimmed.length > SITE_MAX_LENGTH) return undefined;
  if (trimmed.includes("://")) {
    const origin = pageUrlOrigin(trimmed, { allowUserinfo: false, maxLength: SITE_MAX_LENGTH });
    return origin ? canonicalHttpsOrigin(origin) : undefined;
  }
  if (SCHEME_PREFIX.test(trimmed)) {
    if (!BARE_HOST_WITH_PORT.test(trimmed) || KNOWN_NON_HOST_SCHEME.test(trimmed)) {
      return undefined;
    }
  } else if (/[\s/?#@\\*]/.test(trimmed)) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(`https://${trimmed}`);
  } catch {
    return undefined;
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    return undefined;
  }
  const cleanHost = url.hostname.endsWith(".") ? url.hostname.slice(0, -1) : url.hostname;
  if (
    !cleanHost ||
    (ipVersion(cleanHost) === 0 && !isLoopbackHost(cleanHost) && !cleanHost.includes("."))
  ) {
    return undefined;
  }
  return canonicalHttpsOrigin(url.origin);
}

/**
 * Registrable-site key for grouping related origins on the same domain (for example
 * `www.example.com` and `auth.example.com`). Loopback hosts, IP literals and public suffixes
 * never cross-match. Shared hosts on the public suffix list's private section (such as
 * `github.io`) isolate each tenant as its own site.
 */
export function relatedSiteKey(origin: string): string | undefined {
  const normalized = canonicalHttpsOrigin(origin);
  if (!normalized) return undefined;
  const host = normalizeHost(new URL(normalized).hostname);
  if (
    !host ||
    host.includes("*") ||
    isCloudMetadataHost(host) ||
    isLoopbackHost(host) ||
    ipVersion(host) !== 0 ||
    isPublicSuffix(host)
  ) {
    return undefined;
  }
  const site = hostSite(host);
  return site?.includes(".") && !isPublicSuffix(site) ? site : undefined;
}

function savedHttpsOrigin(origin: string): string | undefined {
  const parsed = pageUrlOrigin(origin, { allowUserinfo: false, maxLength: SITE_MAX_LENGTH });
  return parsed ? canonicalHttpsOrigin(parsed) : undefined;
}

/**
 * Classifies how a saved login's origin and `alsoOn` sites match `targetSite`:
 * - `"exact"`: matches the exact normalized HTTPS origin (can be filled with `fill_secret`)
 * - `"related"`: different origin on the same registrable site (signals an existing account,
 *   never auto-filled across origins)
 * - `null`: unrelated or invalid
 */
export function siteMatchKind(
  targetSite: string,
  savedOrigin: string,
  savedAlsoOn: readonly string[] = [],
): "exact" | "related" | null {
  const target = normalizeSiteAccountOrigin(targetSite);
  if (!target) return null;
  const savedOrigins = [savedOrigin, ...savedAlsoOn].flatMap((entry) => {
    const normalized = savedHttpsOrigin(entry);
    return normalized ? [normalized] : [];
  });
  if (savedOrigins.length === 0) return null;
  if (savedOrigins.includes(target)) return "exact";
  const targetKey = relatedSiteKey(target);
  if (!targetKey) return null;
  return savedOrigins.some((saved) => relatedSiteKey(saved) === targetKey) ? "related" : null;
}
