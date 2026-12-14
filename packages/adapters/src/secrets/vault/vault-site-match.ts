import { ipVersion, isLoopbackHost, normalizeHost, otherSiteOrigin } from "@rakazo/contracts";
import { hostSite, isPublicSuffix } from "@rakazo/core/egress";

const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:/i;
const BARE_HOST_WITH_PORT = /^[^\s/?#@\\*]+:\d{1,5}$/;
const KNOWN_NON_HOST_SCHEME = /^(?:http|https|javascript|data|blob|file|mailto):/i;

function canonicalSiteOrigin(raw: string): string | undefined {
  const origin = otherSiteOrigin(raw);
  if (!origin) return undefined;
  const url = new URL(origin);
  if (url.hostname.startsWith(".") || url.hostname.includes("..")) return undefined;
  const host = url.hostname.replace(/\.$/, "");
  if (!host || (isPublicSuffix(host) && !isLoopbackHost(host))) return undefined;
  if (host === url.hostname) return origin;
  url.hostname = host;
  return url.origin;
}

/**
 * Normalizes a site URL or bare domain for existing-account lookup, reusing `otherSiteOrigin`'s
 * HTTPS, userinfo, wildcard, length and cloud-metadata checks while also rejecting bare public
 * suffixes and single-word non-domain inputs.
 */
export function normalizeSiteAccountOrigin(site: string): string | undefined {
  const trimmed = site.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("://")) return canonicalSiteOrigin(trimmed);
  if (SCHEME_PREFIX.test(trimmed)) {
    if (!BARE_HOST_WITH_PORT.test(trimmed) || KNOWN_NON_HOST_SCHEME.test(trimmed)) return undefined;
  } else if (/[\s/?#@\\*]/.test(trimmed)) {
    return undefined;
  }
  const bare = `https://${trimmed}`;
  if (!URL.canParse(bare)) return undefined;
  const url = new URL(bare);
  if (url.pathname !== "/" || url.search || url.hash) return undefined;
  const host = url.hostname.replace(/\.$/, "");
  if (!host || (ipVersion(host) === 0 && !isLoopbackHost(host) && !host.includes("."))) {
    return undefined;
  }
  return canonicalSiteOrigin(bare);
}

/**
 * Registrable-site key for grouping related origins on the same domain. Loopback hosts, IP
 * literals and public suffixes never cross-match; private PSL shared hosts isolate each tenant.
 */
export function relatedSiteKey(origin: string): string | undefined {
  const normalized = canonicalSiteOrigin(origin);
  if (!normalized) return undefined;
  const host = normalizeHost(new URL(normalized).hostname);
  if (isLoopbackHost(host) || ipVersion(host) !== 0) return undefined;
  const site = hostSite(host);
  return site?.includes(".") && !isPublicSuffix(site) ? site : undefined;
}

/**
 * Classifies how a saved login's origin and `alsoOn` sites match `targetSite`:
 * `"exact"` (fillable with `fill_secret`), `"related"` (same registrable site, never auto-filled),
 * or `null`.
 */
export function siteMatchKind(
  targetSite: string,
  savedOrigin: string,
  savedAlsoOn: readonly string[] = [],
): "exact" | "related" | null {
  const target = normalizeSiteAccountOrigin(targetSite);
  if (!target) return null;
  const savedOrigins = [savedOrigin, ...savedAlsoOn].flatMap((entry) => {
    const normalized = canonicalSiteOrigin(entry);
    return normalized ? [normalized] : [];
  });
  if (savedOrigins.length === 0) return null;
  if (savedOrigins.includes(target)) return "exact";
  const targetKey = relatedSiteKey(target);
  return targetKey && savedOrigins.some((saved) => relatedSiteKey(saved) === targetKey)
    ? "related"
    : null;
}
