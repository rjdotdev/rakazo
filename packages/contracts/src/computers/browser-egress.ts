import * as z from "zod";
import {
  ipVersion,
  isBlockedHostname,
  isCloudMetadataHost,
  isInternalHostname,
  isNonPublicAddress,
} from "../clients/network-host.js";
import { Id } from "../ids.js";

const DNS_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const PUBLIC_DNS_NAME = new RegExp(`^(?:${DNS_LABEL}\\.)+${DNS_LABEL}$`);

/** Exact DNS names. Reject names the URL parser would treat as an IP address. */
export const BrowserEgressHost = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .refine(
    (name) =>
      PUBLIC_DNS_NAME.test(name) &&
      ipVersion(name) === 0 &&
      !isInternalHostname(name) &&
      !isCloudMetadataHost(name) &&
      URL.parse(`https://${name}`)?.hostname === name,
    { error: "Enter a website hostname, such as www.example.com" },
  );

/** Empty means all public HTTPS sites; non-empty restricts routing to the listed hostnames. */
export const BrowserEgressHosts = z.array(BrowserEgressHost).max(20);

/**
 * Normalize an upstream HTTP/HTTPS proxy URL, rejecting embedded credentials, paths, and
 * non-public hosts. Both public DNS names and public IP literals are accepted.
 */
export function normalizeBrowserEgressProxyUrl(raw: string): string | null {
  const parsed = URL.parse(raw.trim());
  if (!parsed) return null;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if ((parsed.pathname && parsed.pathname !== "/") || parsed.search || parsed.hash) return null;
  const host = parsed.hostname.toLowerCase();
  if (!host) return null;
  const ip = ipVersion(host);
  if (ip !== 0) {
    if (isNonPublicAddress(host)) return null;
  } else if (!PUBLIC_DNS_NAME.test(host) || isBlockedHostname(host)) {
    return null;
  }
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return parsed.origin;
}

export const BrowserEgressProxyUrl = z
  .string()
  .trim()
  .max(512)
  .transform((value, ctx) => {
    const normalized = normalizeBrowserEgressProxyUrl(value);
    if (!normalized) {
      ctx.addIssue({
        code: "custom",
        message: "Enter a public http:// or https:// proxy address without credentials",
      });
      return z.NEVER;
    }
    return normalized;
  });

const BrowserEgressProxyUsername = z.string().max(512);
const BrowserEgressProxyPassword = z.string().max(1024);

export const BrowserEgressSettings = z.object({
  deviceId: Id,
  hosts: BrowserEgressHosts,
});
export type BrowserEgressSettings = z.infer<typeof BrowserEgressSettings>;

export const BrowserEgressProxySettings = z.object({
  kind: z.literal("proxy"),
  url: BrowserEgressProxyUrl,
  username: BrowserEgressProxyUsername.optional(),
  hasPassword: z.boolean(),
  hosts: BrowserEgressHosts,
});
export type BrowserEgressProxySettings = z.infer<typeof BrowserEgressProxySettings>;

export const BrowserEgressProxyInput = z.object({
  botId: Id,
  url: BrowserEgressProxyUrl,
  username: BrowserEgressProxyUsername.optional(),
  password: BrowserEgressProxyPassword.optional(),
  keepPassword: z.boolean().optional(),
  hosts: BrowserEgressHosts,
});
export type BrowserEgressProxyInput = z.infer<typeof BrowserEgressProxyInput>;

export const BrowserEgressSettingView = z.union([
  BrowserEgressSettings,
  BrowserEgressProxySettings,
]);
export type BrowserEgressSettingView = z.infer<typeof BrowserEgressSettingView>;

const browserEgressRevision = z.uuid();
export const BrowserEgressConsentProof = z.object({
  expectedRevision: browserEgressRevision.nullable(),
  nonce: z.uuid(),
});
export type BrowserEgressConsentProof = z.infer<typeof BrowserEgressConsentProof>;
export const BrowserEgressApproval = BrowserEgressSettings.extend({
  revision: browserEgressRevision,
  consent: BrowserEgressConsentProof,
});
export type BrowserEgressApproval = z.infer<typeof BrowserEgressApproval>;

export const BrowserEgressProxyRecord = z.object({
  kind: z.literal("proxy"),
  url: BrowserEgressProxyUrl,
  username: BrowserEgressProxyUsername.optional(),
  passwordCiphertext: z.string().min(1).optional(),
  hosts: BrowserEgressHosts,
  revision: browserEgressRevision,
});
export type BrowserEgressProxyRecord = z.infer<typeof BrowserEgressProxyRecord>;

export const BrowserEgressConsent = z.object({
  name: z.string().min(1),
  revision: browserEgressRevision.nullable(),
  setting: BrowserEgressApproval.nullish(),
});
export const BrowserEgressActivation = BrowserEgressConsentProof.extend({
  hosts: BrowserEgressHosts,
});
