import type {
  Connection,
  ConnectionCatalogItem,
  McpSourcePreset,
  RoutineConnectorCheckResult,
  RoutineConnectorRequirement,
  RoutineWatch,
} from "@rakazo/contracts";
import {
  FEATURED_CONNECTOR_ALIASES,
  FEATURED_CONNECTOR_IDS,
  FEATURED_CONNECTOR_LABELS,
  matchFeaturedConnectorId,
  normalizeConnectorKey,
} from "../integrations/featured-connectors.js";
import { connectorKindFromToolName } from "../runs/approval/action-approval.js";
import type { CronPreset } from "./schedule.js";

/** Guided setup request sent to chat when a user chooses to set up a routine with the bot. */
export const GUIDED_ROUTINE_SETUP_PROMPT =
  "Help me create a new routine. Walk me through what it should do, when it should run, any required app connectors to check and connect first, and approval or failure behavior, then review and save it.";

/** Shared default schedules for guided routine starter ideas across web and mobile. */
export const ROUTINE_STARTER_SCHEDULES = {
  inbox: { freq: "Weekdays", time: "09:00", n: 1, unit: "hours", cron: "0 9 * * 1-5" },
  calendar: { freq: "Weekdays", time: "08:00", n: 1, unit: "hours", cron: "0 8 * * 1-5" },
  slack: { freq: "Weekdays", time: "17:00", n: 1, unit: "hours", cron: "0 17 * * 1-5" },
  weekly: { freq: "Every week", time: "09:00", n: 1, unit: "hours", cron: "0 9 * * 1" },
} as const satisfies Record<string, CronPreset>;

/** Whether a routine draft has any text or connector-bearing trigger worth checking. */
export function hasRoutineConnectorSignal(input: {
  name?: string;
  prompt?: string;
  messageProvider?: string | null;
  watch?: { kind?: string } | null;
}): boolean {
  return Boolean(
    input.name?.trim() ||
      input.prompt?.trim() ||
      input.messageProvider ||
      input.watch?.kind === "mcp" ||
      input.watch?.kind === "tool",
  );
}

export type RoutineConnectorCandidate =
  | { kind: "messaging"; provider: string; source: "trigger" }
  | {
      kind: "mcp_server";
      serverId?: string;
      slug?: string;
      name?: string;
      source: "trigger" | "instruction";
    }
  | { kind: "install"; installId: string; name: string; source: "trigger" | "instruction" }
  | { kind: "app"; slug: string; name: string; source: "trigger" | "instruction" };

type RoutineConnectorDetectionInput = {
  name?: string;
  prompt?: string;
  messageProvider?: string | null;
  watch?: RoutineWatch | null;
};

type RoutineConnectorDetectionContext = {
  catalog?: readonly Pick<ConnectionCatalogItem, "connectorId" | "slug" | "name" | "logo">[];
  connections?: readonly Pick<
    Connection,
    "id" | "connectorId" | "provider" | "displayName" | "status"
  >[];
  presets?: readonly Pick<McpSourcePreset, "id" | "name" | "site" | "url" | "noAuth" | "logo">[];
  mcpServers?: readonly { id: string; slug: string; name: string; endpoint: string | null }[];
  installs?: readonly { id: string; kind: string; name: string; source: string }[];
};

/**
 * Common English words that also happen to be app or preset names. These only match when
 * explicitly @-mentioned or written with their domain (e.g. "close.com"), never in ordinary prose.
 */
const AMBIGUOUS_CONNECTOR_WORDS = new Set([
  "agent",
  "arc",
  "bank",
  "bot",
  "box",
  "build",
  "cal",
  "calendar",
  "call",
  "card",
  "chat",
  "close",
  "cloud",
  "code",
  "craft",
  "docs",
  "drive",
  "email",
  "executor",
  "files",
  "form",
  "forms",
  "front",
  "git",
  "home",
  "image",
  "inbox",
  "jam",
  "loom",
  "mail",
  "make",
  "meet",
  "mercury",
  "monday",
  "music",
  "neon",
  "news",
  "notes",
  "otter",
  "page",
  "pages",
  "pay",
  "photo",
  "photos",
  "pitch",
  "plain",
  "prisma",
  "ramp",
  "ray",
  "routine",
  "search",
  "server",
  "sheets",
  "shop",
  "slides",
  "socket",
  "square",
  "store",
  "tasks",
  "team",
  "time",
  "video",
  "voice",
  "web",
  "work",
]);

type StaticAppAlias = {
  slug: string;
  name: string;
  terms: readonly string[];
};

const STATIC_APP_ALIASES: readonly StaticAppAlias[] = [
  ...FEATURED_CONNECTOR_IDS.map((id) => ({
    slug: id,
    name: FEATURED_CONNECTOR_LABELS[id],
    terms: FEATURED_CONNECTOR_ALIASES[id],
  })),
  { slug: "google-docs", name: "Google Docs", terms: ["google docs"] },
  { slug: "google-sheets", name: "Google Sheets", terms: ["google sheets"] },
  { slug: "google-slides", name: "Google Slides", terms: ["google slides"] },
  { slug: "github", name: "GitHub", terms: ["github"] },
  { slug: "linear", name: "Linear", terms: ["linear"] },
  { slug: "jira", name: "Jira", terms: ["jira"] },
  { slug: "confluence", name: "Confluence", terms: ["confluence"] },
  { slug: "atlassian", name: "Atlassian", terms: ["atlassian"] },
];

export function canonicalConnectorKey(value: string): string {
  return matchFeaturedConnectorId(value) ?? normalizeConnectorKey(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesTermInText(text: string, term: string): boolean {
  const escaped = escapeRegExp(term.trim());
  if (!escaped) return false;
  // Require non-word boundary before (and reject email local-part like user@gmail.com) and after.
  const pattern = new RegExp(
    "(?<![A-Za-z0-9@._/-])" +
      escaped +
      "(?![A-Za-z0-9_-])|(?<![A-Za-z0-9])@" +
      escaped +
      "(?![A-Za-z0-9_-])",
    "i",
  );
  return pattern.test(text);
}

function matchesExplicitMentionOrDomain(text: string, name: string, site?: string): boolean {
  const escapedName = escapeRegExp(name.trim());
  if (escapedName) {
    const mention = new RegExp(`(?<![A-Za-z0-9])@${escapedName}(?![A-Za-z0-9_-])`, "i");
    if (mention.test(text)) return true;
  }
  if (site) {
    try {
      const host = new URL(site).hostname.replace(/^www\./i, "");
      if (host && matchesTermInText(text, host)) return true;
    } catch {
      // Ignore malformed site URLs.
    }
  }
  return false;
}

function isAmbiguousName(name: string): boolean {
  const trimmed = name.trim().toLowerCase();
  if (!trimmed) return true;
  if (AMBIGUOUS_CONNECTOR_WORDS.has(trimmed)) return true;
  // Single very short word without dots (e.g. "cal", "box") is too ambiguous for bare prose.
  return !trimmed.includes(" ") && !trimmed.includes(".") && trimmed.length < 4;
}

function labelForSlug(slug: string, context: RoutineConnectorDetectionContext): string {
  const featured = matchFeaturedConnectorId(slug);
  if (featured) return FEATURED_CONNECTOR_LABELS[featured];
  const key = canonicalConnectorKey(slug);
  const catalogHit = context.catalog?.find(
    (item) => canonicalConnectorKey(item.slug) === key || canonicalConnectorKey(item.name) === key,
  );
  if (catalogHit) return catalogHit.name;
  const presetHit = context.presets?.find(
    (preset) =>
      canonicalConnectorKey(preset.id) === key || canonicalConnectorKey(preset.name) === key,
  );
  if (presetHit) return presetHit.name;
  const connHit = context.connections?.find((row) => canonicalConnectorKey(row.provider) === key);
  if (connHit?.displayName) return connHit.displayName;
  const staticHit = STATIC_APP_ALIASES.find((entry) => canonicalConnectorKey(entry.slug) === key);
  if (staticHit) return staticHit.name;
  return slug.replace(/[_-]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function extractToolWatchCandidate(
  tool: string,
  context: RoutineConnectorDetectionContext,
): RoutineConnectorCandidate | null {
  const trimmed = tool.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("mcp__")) {
    const rest = trimmed.slice("mcp__".length);
    const slug = rest.split("__")[0]?.split("-")[0]?.trim();
    if (slug) {
      const server = context.mcpServers?.find(
        (item) =>
          item.slug.toLowerCase() === slug.toLowerCase() ||
          canonicalConnectorKey(item.slug) === canonicalConnectorKey(slug),
      );
      return {
        kind: "mcp_server",
        serverId: server?.id,
        slug: server?.slug ?? slug,
        name: server?.name ?? labelForSlug(slug, context),
        source: "trigger",
      };
    }
  }
  if (trimmed.startsWith("installed__")) {
    const installId = trimmed.slice("installed__".length).split("__")[0]?.trim();
    if (installId) {
      const install = context.installs?.find((item) => item.id === installId);
      return {
        kind: "install",
        installId,
        name: install?.name ?? "Connected API",
        source: "trigger",
      };
    }
  }
  const knownProviders = [
    ...(context.catalog?.map((item) => item.slug) ?? []),
    ...(context.connections?.map((row) => row.provider) ?? []),
    ...(context.presets?.map((preset) => preset.id) ?? []),
  ];
  const kind = connectorKindFromToolName(trimmed, knownProviders);
  if (!kind || kind === "mcp" || kind === "installed") return null;
  const key = canonicalConnectorKey(kind);
  const isKnownProvider =
    matchFeaturedConnectorId(kind) !== null ||
    STATIC_APP_ALIASES.some((entry) => canonicalConnectorKey(entry.slug) === key) ||
    knownProviders.some((provider) => canonicalConnectorKey(provider) === key);
  if (!isKnownProvider) return null;
  return {
    kind: "app",
    slug: kind,
    name: labelForSlug(kind, context),
    source: "trigger",
  };
}

/**
 * Determine which connectors/integrations a routine draft requires from its triggers and text.
 * Runs on the backend against the user's real catalogs, saved connections, MCP servers, and installs.
 */
export function extractRoutineConnectorCandidates(
  input: RoutineConnectorDetectionInput,
  context: RoutineConnectorDetectionContext = {},
): RoutineConnectorCandidate[] {
  const candidates: RoutineConnectorCandidate[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (key: string, candidate: RoutineConnectorCandidate) => {
    if (!key || seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push(candidate);
  };

  // 1. Explicit trigger requirements first.
  const messageProvider = input.messageProvider?.trim().toLowerCase() || null;
  if (messageProvider) {
    pushUnique(`messaging:${messageProvider}`, {
      kind: "messaging",
      provider: messageProvider,
      source: "trigger",
    });
    // Avoid duplicating the same chat app (e.g. Slack trigger + "Slack" in prompt).
    seenKeys.add(`app:${canonicalConnectorKey(messageProvider)}`);
  }

  if (input.watch?.kind === "mcp" && input.watch.mcpEvent) {
    const serverId = input.watch.mcpEvent.serverId;
    const server = context.mcpServers?.find((item) => item.id === serverId);
    pushUnique(`mcp_server:${serverId}`, {
      kind: "mcp_server",
      serverId,
      slug: server?.slug,
      name: server?.name,
      source: "trigger",
    });
    if (server?.name) seenKeys.add(`app:${canonicalConnectorKey(server.name)}`);
  } else if (input.watch?.kind === "tool" && input.watch.tool) {
    const candidate = extractToolWatchCandidate(input.watch.tool, context);
    if (candidate) {
      if (candidate.kind === "mcp_server") {
        pushUnique(
          candidate.serverId
            ? `mcp_server:${candidate.serverId}`
            : `mcp_slug:${canonicalConnectorKey(candidate.slug ?? "")}`,
          candidate,
        );
      } else if (candidate.kind === "install") {
        pushUnique(`install:${candidate.installId}`, candidate);
      } else if (candidate.kind === "app") {
        pushUnique(`app:${canonicalConnectorKey(candidate.slug)}`, candidate);
      }
    }
  }

  // 2. Instruction / name mentions against catalogs and saved integrations.
  const text = [input.name ?? "", input.prompt ?? ""].join("\n").trim();
  if (!text) return candidates;

  // 2a. Curated high-confidence app aliases (featured & common workspace apps).
  for (const alias of STATIC_APP_ALIASES) {
    if (!alias.terms.some((term) => matchesTermInText(text, term))) continue;
    // Jira/Confluence map to a dedicated managed catalog app when present, else Atlassian preset.
    if (alias.slug === "jira" || alias.slug === "confluence") {
      const hasDirectCatalog =
        context.catalog?.some(
          (item) =>
            canonicalConnectorKey(item.slug) === alias.slug ||
            canonicalConnectorKey(item.name) === alias.slug,
        ) || context.connections?.some((row) => canonicalConnectorKey(row.provider) === alias.slug);
      const slug = hasDirectCatalog ? alias.slug : "atlassian";
      const name = hasDirectCatalog ? alias.name : "Atlassian";
      pushUnique(`app:${canonicalConnectorKey(slug)}`, {
        kind: "app",
        slug,
        name,
        source: "instruction",
      });
      continue;
    }
    pushUnique(`app:${canonicalConnectorKey(alias.slug)}`, {
      kind: "app",
      slug: alias.slug,
      name: alias.name,
      source: "instruction",
    });
  }

  // 2b. Built-in auth-requiring MCP presets.
  for (const preset of context.presets ?? []) {
    if (preset.noAuth) continue;
    const key = `app:${canonicalConnectorKey(preset.id)}`;
    if (seenKeys.has(key)) continue;
    const matched = isAmbiguousName(preset.name)
      ? matchesExplicitMentionOrDomain(text, preset.name, preset.site)
      : matchesTermInText(text, preset.name) ||
        matchesExplicitMentionOrDomain(text, preset.name, preset.site);
    if (matched) {
      pushUnique(key, {
        kind: "app",
        slug: preset.id,
        name: preset.name,
        source: "instruction",
      });
    }
  }

  // 2c. Managed connector catalog apps and previously saved connections.
  for (const item of context.catalog ?? []) {
    const key = `app:${canonicalConnectorKey(item.slug)}`;
    if (seenKeys.has(key)) continue;
    const matched = isAmbiguousName(item.name)
      ? matchesExplicitMentionOrDomain(text, item.name)
      : matchesTermInText(text, item.name);
    if (matched) {
      pushUnique(key, {
        kind: "app",
        slug: item.slug,
        name: item.name,
        source: "instruction",
      });
    }
  }
  for (const row of context.connections ?? []) {
    const key = `app:${canonicalConnectorKey(row.provider)}`;
    if (seenKeys.has(key)) continue;
    const label = row.displayName.trim() || row.provider;
    const matched = isAmbiguousName(label)
      ? matchesExplicitMentionOrDomain(text, label)
      : matchesTermInText(text, label) ||
        (!isAmbiguousName(row.provider) && matchesTermInText(text, row.provider));
    if (matched) {
      pushUnique(key, {
        kind: "app",
        slug: row.provider,
        name: label,
        source: "instruction",
      });
    }
  }

  // 2d. User's saved MCP servers (deduped against already-matched preset/app keys).
  for (const server of context.mcpServers ?? []) {
    const appKey = `app:${canonicalConnectorKey(server.name)}`;
    const serverKey = `mcp_server:${server.id}`;
    if (seenKeys.has(serverKey) || seenKeys.has(appKey)) continue;
    const matched = isAmbiguousName(server.name)
      ? matchesExplicitMentionOrDomain(text, server.name)
      : matchesTermInText(text, server.name);
    if (matched) {
      pushUnique(serverKey, {
        kind: "mcp_server",
        serverId: server.id,
        slug: server.slug,
        name: server.name,
        source: "instruction",
      });
    }
  }

  // 2e. User's installed API/GraphQL/MCP capability sources.
  for (const install of context.installs ?? []) {
    const appKey = `app:${canonicalConnectorKey(install.name)}`;
    const installKey = `install:${install.id}`;
    if (seenKeys.has(installKey) || seenKeys.has(appKey)) continue;
    const matched = isAmbiguousName(install.name)
      ? matchesExplicitMentionOrDomain(text, install.name)
      : matchesTermInText(text, install.name);
    if (matched) {
      pushUnique(installKey, {
        kind: "install",
        installId: install.id,
        name: install.name,
        source: "instruction",
      });
    }
  }

  return candidates;
}

export function missingRoutineConnectors(
  result: Pick<RoutineConnectorCheckResult, "connectors"> | null | undefined,
): RoutineConnectorRequirement[] {
  if (!result) return [];
  return result.connectors.filter((item) => item.status !== "connected");
}

function joinConnectorNames(names: readonly string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

export function formatMissingConnectorsMessage(
  missing: readonly Pick<RoutineConnectorRequirement, "name" | "status">[],
): string {
  if (missing.length === 0) return "";
  const names = joinConnectorNames(missing.map((item) => item.name));
  const allReconnect = missing.every((item) => item.status === "needs_reconnect");
  const verb = allReconnect ? "Reconnect" : "Connect";
  return `${verb} ${names} before saving this active routine.`;
}
