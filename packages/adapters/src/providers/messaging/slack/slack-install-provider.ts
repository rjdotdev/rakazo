import { createHmac, timingSafeEqual } from "node:crypto";
import type { MessagingInstallProvider, MessagingMember } from "@rakazo/adapter-kit";
import { MessagingInstallRefusedError } from "@rakazo/adapter-kit";
import { readBoundedJsonResponse } from "@rakazo/core";
import {
  ChatSdkMessagingSurface,
  MESSAGING_WEBHOOK_MAX_BODY_BYTES,
  readBoundedText,
} from "../../../messaging/chat-sdk-surface.js";
import { messagingPlatformsFromEnv } from "../../../messaging/messaging-platforms.js";
import { SLACK_MESSAGING_CAPABILITIES, slackOutbound } from "./slack-messaging.js";

const MAX_OAUTH_RESPONSE_BYTES = 64 * 1024;
const MAX_MEMBER_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_MEMBER_PAGES = 10;
type SlackUserPage = {
  ok?: boolean;
  members?: Array<{
    id?: string;
    name?: string;
    real_name?: string;
    profile?: { display_name?: string };
    deleted?: boolean;
    is_bot?: boolean;
    is_restricted?: boolean;
    is_ultra_restricted?: boolean;
    is_stranger?: boolean;
  }>;
  response_metadata?: { next_cursor?: string };
};
/** What Slack answers for a code the person can get again by starting over. */
const SLACK_REFUSED_CODES = new Set(["invalid_code", "code_already_used"]);

const SCOPES = [
  "app_mentions:read",
  "chat:write",
  "channels:read",
  "channels:history",
  "groups:read",
  "groups:history",
  "im:read",
  "im:write",
  "im:history",
  "mpim:read",
  "mpim:history",
  "users:read",
  "reactions:write",
  "files:read",
  "files:write",
];

export class SlackInstallProvider implements MessagingInstallProvider {
  readonly provider = "slack";
  readonly capabilities = { ...SLACK_MESSAGING_CAPABILITIES, memberDirectory: true };
  readonly outbound = slackOutbound;
  constructor(
    private readonly config: {
      clientId: string;
      clientSecret: string;
      signingSecret: string;
      redirectUri: string;
    },
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  authorizeUrl(state: string): string {
    const url = new URL("https://slack.com/oauth/v2/authorize");
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      scope: SCOPES.join(","),
      redirect_uri: this.config.redirectUri,
      state,
    }).toString();
    return url.toString();
  }

  async exchange(code: string) {
    const response = await this.fetcher("https://slack.com/api/oauth.v2.access", {
      method: "POST",
      body: new URLSearchParams({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        redirect_uri: this.config.redirectUri,
        code,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const result = await readBoundedJsonResponse<{
      ok?: boolean;
      access_token?: string;
      team?: { id?: string; name?: string };
      authed_user?: { id?: string };
      is_enterprise_install?: boolean;
      refresh_token?: string;
      error?: string;
    }>(response, MAX_OAUTH_RESPONSE_BYTES).catch(() => undefined);
    if (response.ok && result?.ok === false && SLACK_REFUSED_CODES.has(result.error ?? ""))
      throw new MessagingInstallRefusedError("Slack workspace authorization failed");
    // Org-wide installs need distinct lifecycle support.
    if (response.ok && result?.ok && result.is_enterprise_install)
      throw new MessagingInstallRefusedError("Slack workspace authorization failed");
    // Rotating tokens are an app setting this does not support, so they are a fault too.
    if (
      !response.ok ||
      !result?.ok ||
      !result.access_token ||
      !result.team?.id ||
      result.refresh_token
    )
      throw new Error("Slack workspace authorization failed");
    return {
      workspaceId: result.team.id,
      workspaceName: result.team.name ?? "Slack",
      credential: result.access_token,
      ...(result.authed_user?.id ? { ownerId: result.authed_user.id } : {}),
    };
  }

  surface(credential: string) {
    return new ChatSdkMessagingSurface(
      messagingPlatformsFromEnv({
        slackBotToken: credential,
        slackSigningSecret: this.config.signingSecret,
      }),
    );
  }

  async listMembers(credential: string, signal: AbortSignal) {
    const members: MessagingMember[] = [];
    let cursor = "";
    for (let page = 0; page < MAX_MEMBER_PAGES; page += 1) {
      const url = new URL("https://slack.com/api/users.list");
      url.search = new URLSearchParams({ limit: "200", ...(cursor && { cursor }) }).toString();
      const response = await this.fetcher(url.toString(), {
        headers: { authorization: `Bearer ${credential}` },
        signal,
      });
      const result = await readBoundedJsonResponse<SlackUserPage>(response, MAX_MEMBER_PAGE_BYTES);
      if (!response.ok || !result.ok || !result.members)
        throw new Error("Slack member listing failed");
      for (const user of result.members) {
        // Guests, Slack Connect people, apps and deactivated accounts are not teammates.
        if (
          !user.id ||
          user.id === "USLACKBOT" ||
          user.deleted ||
          user.is_bot ||
          user.is_restricted ||
          user.is_ultra_restricted ||
          user.is_stranger
        )
          continue;
        members.push({
          id: user.id,
          name: user.profile?.display_name || user.real_name || user.name || user.id,
          ...(user.name && { handle: user.name }),
        });
      }
      cursor = result.response_metadata?.next_cursor ?? "";
      if (!cursor) break;
    }
    return { members, truncated: Boolean(cursor) };
  }

  async parseWebhook(request: Request) {
    const body = await readBoundedText(request, MESSAGING_WEBHOOK_MAX_BODY_BYTES);
    if (body === null) throw new Error("Invalid webhook");
    const timestamp = request.headers.get("x-slack-request-timestamp") ?? "";
    const signature = request.headers.get("x-slack-signature") ?? "";
    if (!/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
      throw new Error("Invalid webhook");
    const expected = Buffer.from(
      `v0=${createHmac("sha256", this.config.signingSecret).update(`v0:${timestamp}:${body}`).digest("hex")}`,
    );
    const actual = Buffer.from(signature);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new Error("Invalid webhook");
    const payload = JSON.parse(body) as {
      type?: string;
      challenge?: string;
      team_id?: string;
      event?: { type?: string };
    };
    return {
      request: new Request(request.url, { method: request.method, headers: request.headers, body }),
      workspaceId: payload.team_id,
      challenge: payload.type === "url_verification" ? payload.challenge : undefined,
      uninstalled: payload.event?.type === "app_uninstalled",
    };
  }
}
