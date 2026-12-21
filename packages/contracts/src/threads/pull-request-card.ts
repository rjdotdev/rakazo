import * as z from "zod";

export const PULL_REQUEST_URL_MAX_LENGTH = 2048;
const MAX_PATH_SEGMENT_LENGTH = 100;
const MAX_PR_NUMBER_LENGTH = 10;

const PullRequestStatusSchema = z.enum(["open", "draft", "merged", "closed"]);
export type PullRequestStatus = z.infer<typeof PullRequestStatusSchema>;

const PullRequestPreviewSchema = z.object({
  provider: z.string().min(1).max(64),
  url: z.url().max(PULL_REQUEST_URL_MAX_LENGTH),
  repository: z.string().min(1).max(256),
  number: z.number().int().positive(),
  title: z.string().min(1).max(512),
  status: PullRequestStatusSchema,
  author: z.string().min(1).max(128),
  headBranch: z.string().min(1).max(256),
  baseBranch: z.string().min(1).max(256),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type PullRequestPreview = z.infer<typeof PullRequestPreviewSchema>;

export const PullRequestPreviewAnswerSchema = z.object({
  preview: PullRequestPreviewSchema.nullable(),
  retry: z.boolean().optional(),
  /** Milliseconds until a rate-limited credential scope may be retried. */
  retryAfterMs: z.number().int().nonnegative().optional(),
});
export type PullRequestPreviewAnswer = z.infer<typeof PullRequestPreviewAnswerSchema>;

export type PullRequestRef = {
  provider: string;
  host: string;
  owner: string;
  repo: string;
  repository: string;
  number: number;
  url: string;
};

/** Provider-neutral URL descriptor for matching pull request links via pathname segments. */
export type PullRequestHostDescriptor = {
  readonly provider: string;
  readonly hosts: readonly string[];
  parsePath(url: URL, host: string): PullRequestRef | null;
};

function isSlugCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 45 ||
    code === 46 ||
    code === 95
  );
}

function isSafeRepoSegment(segment: string | undefined): segment is string {
  if (!segment || segment.length > MAX_PATH_SEGMENT_LENGTH) return false;
  if (segment === "." || segment === "..") return false;
  for (let i = 0; i < segment.length; i += 1) {
    if (!isSlugCharCode(segment.charCodeAt(i))) return false;
  }
  return true;
}

function parsePositiveIntegerSegment(segment: string | undefined): number | null {
  if (!segment || segment.length > MAX_PR_NUMBER_LENGTH) return null;
  for (let i = 0; i < segment.length; i += 1) {
    const code = segment.charCodeAt(i);
    if (code < 48 || code > 57) return null;
  }
  const value = Number(segment);
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  return String(value) === segment ? value : null;
}

function pathnameSegments(pathname: string): string[] {
  const trimmed = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (!trimmed.startsWith("/")) return [];
  return trimmed.slice(1).split("/");
}

export const GITHUB_PULL_REQUEST_HOST: PullRequestHostDescriptor = {
  provider: "github",
  hosts: ["github.com"],
  parsePath(url, host) {
    const segments = pathnameSegments(url.pathname);
    if (segments.length !== 4 || segments[2] !== "pull") return null;
    const owner = segments[0];
    const repo = segments[1];
    const number = parsePositiveIntegerSegment(segments[3]);
    if (!isSafeRepoSegment(owner) || !isSafeRepoSegment(repo) || number === null) return null;
    return {
      provider: "github",
      host,
      owner,
      repo,
      repository: `${owner}/${repo}`,
      number,
      url: `https://${host}/${owner}/${repo}/pull/${number}`,
    };
  },
};

const DEFAULT_PULL_REQUEST_HOSTS: readonly PullRequestHostDescriptor[] = [GITHUB_PULL_REQUEST_HOST];

/**
 * Parses an HTTPS pull request URL using `new URL()` and pathname segments only.
 * Returns null for non-HTTPS, credentialed, custom-port, or unsupported URLs.
 */
export function parsePullRequestUrl(
  input: string,
  descriptors: readonly PullRequestHostDescriptor[] = DEFAULT_PULL_REQUEST_HOSTS,
): PullRequestRef | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > PULL_REQUEST_URL_MAX_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  for (const descriptor of descriptors) {
    if (!descriptor.hosts.includes(host)) continue;
    const parsed = descriptor.parsePath(url, host);
    if (parsed) return parsed;
  }
  return null;
}

/** Normalized cache identity for a pull request reference. */
export function pullRequestCacheId(ref: PullRequestRef): string {
  return `${ref.provider}:${ref.host.toLowerCase()}:${ref.owner.toLowerCase()}:${ref.repo.toLowerCase()}:${ref.number}`;
}

/** Returns the parsed reference only when the entire message text is one pull request URL. */
export function solePullRequestUrl(
  text: string,
  descriptors: readonly PullRequestHostDescriptor[] = DEFAULT_PULL_REQUEST_HOSTS,
): PullRequestRef | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 32) return null;
  }
  return parsePullRequestUrl(trimmed, descriptors);
}
