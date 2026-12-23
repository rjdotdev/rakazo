import type { MessagingMemberMatches, MessagingMemberProfile } from "@rakazo/adapter-kit";
import { readBoundedJsonResponse } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import { MESSAGING_SEND_TIMEOUT_MS } from "../../../messaging/messaging-platform-descriptor.js";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_MEMBER_PAGES = 10;
/** Slack limits how often an app may ask for a person's presence, so a lookup reads only a few. */
const MAX_MATCHES = 5;
/** How long the listing is reused for matching; status and presence are always read fresh. */
const SLACK_MEMBERS_TTL_MS = 10 * 60_000;

type SlackUser = {
  id: string;
  team_id?: string;
  name?: string;
  real_name?: string;
  profile?: {
    display_name?: string;
    title?: string;
    status_text?: string;
    status_emoji?: string;
    /** Unix seconds; 0 when the status does not expire. */
    status_expiration?: number;
  };
  tz?: string;
  tz_label?: string;
  /** Seconds from UTC, daylight saving included. */
  tz_offset?: number;
  deleted?: boolean;
  is_bot?: boolean;
  is_restricted?: boolean;
  is_ultra_restricted?: boolean;
  is_stranger?: boolean;
};

async function slackGet<T>(
  fetcher: typeof fetch,
  credential: string,
  method: string,
  params: Record<string, string>,
  signal: AbortSignal,
): Promise<T> {
  const url = new URL(`https://slack.com/api/${method}`);
  url.search = new URLSearchParams(params).toString();
  const response = await fetcher(url.toString(), {
    headers: { authorization: `Bearer ${credential}` },
    signal,
  });
  const result = await readBoundedJsonResponse<T & { ok?: boolean }>(response, MAX_RESPONSE_BYTES);
  if (!response.ok || !result.ok) throw new Error(`Slack ${method} failed`);
  return result;
}

/** Guests, Slack Connect people, apps and deactivated accounts are not teammates. */
function isTeammate(user: Partial<SlackUser>): user is SlackUser {
  return Boolean(
    user.id &&
      user.id !== "USLACKBOT" &&
      !user.deleted &&
      !user.is_bot &&
      !user.is_restricted &&
      !user.is_ultra_restricted &&
      !user.is_stranger,
  );
}

export function slackDisplayName(user: SlackUser): string {
  return user.profile?.display_name || user.real_name || user.name || user.id;
}

/** The workspace's full, active members, up to a bound. */
export async function listSlackUsers(
  fetcher: typeof fetch,
  credential: string,
  signal: AbortSignal,
): Promise<{ users: SlackUser[]; truncated: boolean }> {
  const users: SlackUser[] = [];
  let cursor = "";
  for (let page = 0; page < MAX_MEMBER_PAGES; page += 1) {
    const result = await slackGet<{
      members?: Partial<SlackUser>[];
      response_metadata?: { next_cursor?: string };
    }>(fetcher, credential, "users.list", { limit: "200", ...(cursor && { cursor }) }, signal);
    if (!result.members) throw new Error("Slack users.list failed");
    users.push(...result.members.filter(isTeammate));
    cursor = result.response_metadata?.next_cursor ?? "";
    if (!cursor) break;
  }
  return { users, truncated: Boolean(cursor) };
}

/**
 * Finds members by name, title or id. Names are reused until they expire, and a listing still
 * running is shared; a failed one is tried again. Only a full member may ask.
 */
export function slackMemberLookup(
  credential: string,
  fetcher: typeof fetch = fetch,
  now = Date.now,
): (
  query: string,
  requesterId: string,
  signal: AbortSignal,
) => Promise<MessagingMemberMatches | undefined> {
  const load = async (signal: AbortSignal) => {
    const [{ team_id: teamId }, listed] = await Promise.all([
      slackGet<{ team_id: string }>(fetcher, credential, "auth.test", {}, signal),
      listSlackUsers(fetcher, credential, signal),
    ]);
    return { teamId, ...listed };
  };
  let cached: { listing: ReturnType<typeof load>; expiresAt: number } | undefined;
  const list = () => {
    if (cached && cached.expiresAt > now()) return cached.listing;
    // Its own deadline: one caller's cancelled run must not stop the others.
    const signal = AbortSignal.timeout(MESSAGING_SEND_TIMEOUT_MS);
    const entry = {
      listing: load(signal),
      expiresAt: now() + SLACK_MEMBERS_TTL_MS,
    };
    cached = entry;
    entry.listing.catch(() => {
      if (cached === entry) cached = undefined;
    });
    return entry.listing;
  };
  const read = <T>(method: string, user: string, signal: AbortSignal) =>
    slackGet<T>(fetcher, credential, method, { user }, signal);

  // Slack Connect people in a shared channel are not strangers, so their workspace is compared too.
  const fullMember = async (id: string, teamId: string, signal: AbortSignal) => {
    const { user } = await read<{ user: SlackUser }>("users.info", id, signal);
    return isTeammate(user) && user.team_id === teamId ? user : undefined;
  };

  return async (query, requesterId, signal) => {
    const words = query.toLocaleLowerCase().split(" ");
    const { teamId, users, truncated } = await list();
    if (!(await fullMember(requesterId, teamId, signal))) return undefined;
    const matches = users.filter((user) => {
      const { display_name, title } = user.profile ?? {};
      const text = [user.id, display_name, user.real_name, user.name, title].join(" ");
      return words.every((word) => text.toLocaleLowerCase().includes(word));
    });
    const members = await Promise.all(
      matches.slice(0, MAX_MATCHES).map(async ({ id }) => {
        const [user, status] = await Promise.all([
          fullMember(id, teamId, signal),
          bestEffort(
            "Slack presence lookup",
            read<{ presence: "active" | "away" }>("users.getPresence", id, signal),
          ),
        ]);
        return user ? [slackMemberProfile(user, status?.presence, now())] : [];
      }),
    );
    return { members: members.flat(), truncated: truncated || matches.length > MAX_MATCHES };
  };
}

/** Never their email, phone or other contact details. */
function slackMemberProfile(
  user: SlackUser,
  presence: "active" | "away" | undefined,
  now: number,
): MessagingMemberProfile {
  const { title, status_text, status_emoji, status_expiration = 0 } = user.profile ?? {};
  const endsAt = status_expiration * 1000;
  return {
    userId: user.id,
    displayName: slackDisplayName(user),
    realName: user.real_name,
    title,
    presence,
    ...((!endsAt || endsAt > now) && {
      statusText: status_text,
      statusEmoji: status_emoji,
      statusExpiration: endsAt ? new Date(endsAt).toISOString() : undefined,
    }),
    tz: user.tz,
    tzLabel: user.tz_label,
    tzOffset: user.tz_offset === undefined ? undefined : user.tz_offset / 3600,
  };
}
