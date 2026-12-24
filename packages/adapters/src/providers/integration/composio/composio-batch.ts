import type { ConnectorTool, OutgoingDraftDescriptor, ToolBatch } from "@rakazo/adapter-kit";

export const COMPOSIO_MULTI_EXECUTE_TOOL = "COMPOSIO_MULTI_EXECUTE_TOOL";
const outgoingDrafts: Readonly<Record<string, OutgoingDraftDescriptor>> = {
  GMAIL_SEND_EMAIL: {
    kind: "email",
    source: "Gmail",
    keys: { to: "recipient_email", subject: "subject", body: "body" },
    defaults: { user_id: "me", is_html: false, cc: [], bcc: [] },
    preservedKeys: ["thread_id"],
    recipientAlias: "to",
    extras: {
      bcc: "bcc",
      files: { key: "attachment", from: "computer" },
      signature: "include_signature",
    },
  },
  OUTLOOK_SEND_EMAIL: {
    kind: "email",
    source: "Outlook",
    keys: { to: "to_email", subject: "subject", body: "body" },
    defaults: { user_id: "me", is_html: false, cc_emails: [], bcc_emails: [], attachment: [] },
    recipientAlias: "to",
    extras: { bcc: "bcc_emails", files: { key: "attachment", from: "computer" } },
  },
  SLACK_SEND_MESSAGE: {
    kind: "message",
    source: "Slack",
    keys: { to: "channel", body: "text" },
    preservedKeys: ["thread_ts"],
  },
  TWITTER_CREATION_OF_A_POST: {
    kind: "post",
    source: "X",
    keys: { body: "text", replyTo: "reply_in_reply_to_tweet_id" },
    postLink: "https://x.com/i/web/status/",
  },
};

// Only the SDK uploads a file from the bot's computer, so over MCP a file keeps the full card.
const mcpOutgoingDrafts = Object.fromEntries(
  Object.entries(outgoingDrafts).map(([name, draft]) => [
    name,
    draft.kind === "post" || !draft.extras
      ? draft
      : { ...draft, extras: { ...draft.extras, files: undefined } },
  ]),
);

const COMPOSIO_BATCH: ToolBatch = {
  items: "tools",
  action: "tool_slug",
  arguments: "arguments",
};

export function composioOutgoingDraft(toolName: string): OutgoingDraftDescriptor | undefined {
  return Object.hasOwn(outgoingDrafts, toolName) ? outgoingDrafts[toolName] : undefined;
}

/**
 * Composio runs every action through one batch tool, naming each in `tools[].tool_slug`, whether
 * its tools come from a Composio session or a Composio MCP server.
 */
export function composioToolBatch(toolName: string): ToolBatch | undefined {
  return toolName === COMPOSIO_MULTI_EXECUTE_TOOL ? COMPOSIO_BATCH : undefined;
}

export function composioSessionToolBatch(toolName: string): ToolBatch | undefined {
  const batch = composioToolBatch(toolName);
  return batch && { ...batch, outgoingDrafts };
}

export function composioMcpToolFields(
  name: string,
  endpoint: string | null | undefined,
): Pick<ConnectorTool, "batch" | "outgoingDraft"> {
  const url = endpoint && URL.canParse(endpoint) ? new URL(endpoint) : undefined;
  const knownEndpoint =
    (url?.origin === "https://connect.composio.dev" && url.pathname === "/mcp") ||
    (url?.origin === "https://app.composio.dev" &&
      /^\/tool_router\/v3\/trs_[a-zA-Z0-9_-]+\/mcp$/.test(url.pathname));
  const batch = composioToolBatch(name);
  return knownEndpoint
    ? {
        batch: batch && { ...batch, outgoingDrafts: mcpOutgoingDrafts },
        outgoingDraft: composioOutgoingDraft(name) && mcpOutgoingDrafts[name],
      }
    : { batch };
}
