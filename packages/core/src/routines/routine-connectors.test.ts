import { describe, expect, it } from "vitest";
import { MCP_SOURCE_PRESETS } from "../integrations/mcp-source-presets.js";
import {
  extractRoutineConnectorCandidates,
  formatMissingConnectorsMessage,
  missingRoutineConnectors,
} from "./routine-connectors.js";

describe("extractRoutineConnectorCandidates", () => {
  it("detects featured apps mentioned in routine name and instruction", () => {
    const candidates = extractRoutineConnectorCandidates(
      {
        name: "Morning brief",
        prompt: "Summarize unread Gmail threads, check Google Calendar, and post in Slack.",
      },
      { presets: MCP_SOURCE_PRESETS },
    );
    expect(candidates).toEqual([
      { kind: "app", slug: "gmail", name: "Gmail", source: "instruction" },
      { kind: "app", slug: "google-calendar", name: "Google Calendar", source: "instruction" },
      { kind: "app", slug: "slack", name: "Slack", source: "instruction" },
    ]);
  });

  it("ignores generic words, email addresses, and ambiguous English words in prose", () => {
    const candidates = extractRoutineConnectorCandidates(
      {
        name: "Monday inbox check",
        prompt:
          "Every Monday close stale notes, ramp up the review, and email alice@gmail.com about the files.",
      },
      { presets: MCP_SOURCE_PRESETS },
    );
    expect(candidates).toEqual([]);
  });

  it("matches ambiguous preset names only via explicit @mention or domain", () => {
    const byMention = extractRoutineConnectorCandidates(
      { prompt: "Check leads in @Close every morning." },
      { presets: MCP_SOURCE_PRESETS },
    );
    expect(byMention).toEqual([
      { kind: "app", slug: "close", name: "Close", source: "instruction" },
    ]);

    const byDomain = extractRoutineConnectorCandidates(
      { prompt: "Review tasks on monday.com and bookings on cal.com." },
      { presets: MCP_SOURCE_PRESETS },
    );
    expect(byDomain).toEqual([
      { kind: "app", slug: "monday", name: "monday.com", source: "instruction" },
      { kind: "app", slug: "cal", name: "Cal.com", source: "instruction" },
    ]);
  });

  it("detects explicit messaging, MCP event, and tool watch trigger dependencies", () => {
    const messaging = extractRoutineConnectorCandidates({
      prompt: "Reply to the Slack message with a summary.",
      messageProvider: "slack",
    });
    expect(messaging).toEqual([{ kind: "messaging", provider: "slack", source: "trigger" }]);

    const mcpEvent = extractRoutineConnectorCandidates(
      {
        prompt: "Summarize completed builds.",
        watch: {
          kind: "mcp",
          everyMinutes: 15,
          loud: false,
          mcpEvent: { serverId: "srv-1", name: "build.completed", arguments: {} },
        },
      },
      { mcpServers: [{ id: "srv-1", slug: "build-events", name: "Build events", endpoint: null }] },
    );
    expect(mcpEvent).toEqual([
      {
        kind: "mcp_server",
        serverId: "srv-1",
        slug: "build-events",
        name: "Build events",
        source: "trigger",
      },
    ]);

    const toolWatch = extractRoutineConnectorCandidates(
      {
        prompt: "Alert on new messages.",
        watch: {
          kind: "tool",
          everyMinutes: 15,
          loud: false,
          tool: "google_calendar-list-events",
          args: {},
        },
      },
      { presets: MCP_SOURCE_PRESETS },
    );
    expect(toolWatch).toEqual([
      {
        kind: "app",
        slug: "google_calendar",
        name: "Google Calendar",
        source: "trigger",
      },
    ]);
  });

  it("maps Jira to direct catalog item when present and Atlassian preset otherwise", () => {
    const withPresetOnly = extractRoutineConnectorCandidates(
      { prompt: "Check Jira sprint blockers." },
      { presets: MCP_SOURCE_PRESETS },
    );
    expect(withPresetOnly).toEqual([
      { kind: "app", slug: "atlassian", name: "Atlassian", source: "instruction" },
    ]);

    const withDirectCatalog = extractRoutineConnectorCandidates(
      { prompt: "Check Jira sprint blockers." },
      {
        presets: MCP_SOURCE_PRESETS,
        catalog: [{ connectorId: "composio", slug: "jira", name: "Jira", logo: null }],
      },
    );
    expect(withDirectCatalog).toEqual([
      { kind: "app", slug: "jira", name: "Jira", source: "instruction" },
    ]);
  });

  it("detects user saved MCP servers and installed API sources without duplicating presets", () => {
    const candidates = extractRoutineConnectorCandidates(
      { prompt: "Check PagerDuty incidents and Notion pages." },
      {
        presets: MCP_SOURCE_PRESETS,
        mcpServers: [
          { id: "s1", slug: "notion", name: "Notion", endpoint: "https://mcp.notion.com/mcp" },
          { id: "s2", slug: "pagerduty", name: "PagerDuty", endpoint: "https://pd.example/mcp" },
        ],
      },
    );
    expect(candidates).toEqual([
      { kind: "app", slug: "notion", name: "Notion", source: "instruction" },
      {
        kind: "mcp_server",
        serverId: "s2",
        slug: "pagerduty",
        name: "PagerDuty",
        source: "instruction",
      },
    ]);
  });
});

describe("missingRoutineConnectors and formatMissingConnectorsMessage", () => {
  it("filters non-connected items and formats plain English messages", () => {
    const missing = missingRoutineConnectors({
      connectors: [
        {
          key: "app:gmail",
          name: "Gmail",
          logo: null,
          kind: "app",
          status: "connected",
          source: "instruction",
          connectTarget: null,
        },
        {
          key: "app:slack",
          name: "Slack",
          logo: null,
          kind: "app",
          status: "missing",
          source: "instruction",
          connectTarget: { kind: "mcp_preset", presetId: "slack" },
        },
      ],
    });
    expect(missing.map((item) => item.name)).toEqual(["Slack"]);
    expect(formatMissingConnectorsMessage(missing)).toBe(
      "Connect Slack before saving this active routine.",
    );
    expect(formatMissingConnectorsMessage([{ name: "Gmail", status: "needs_reconnect" }])).toBe(
      "Reconnect Gmail before saving this active routine.",
    );
    expect(
      formatMissingConnectorsMessage([
        { name: "Gmail", status: "missing" },
        { name: "Slack", status: "missing" },
        { name: "Notion", status: "needs_reconnect" },
      ]),
    ).toBe("Connect Gmail, Slack, and Notion before saving this active routine.");
  });
});
