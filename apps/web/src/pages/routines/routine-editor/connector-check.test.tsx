// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { Routine, RoutineConnectorCheckResult } from "@rakazo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spaceQueries } from "../../../lib/query/query";
import { createQueryRoot as createRoot } from "../../../lib/query/query-root.test-support";
import type { RoutineDraftState } from "../../../lib/routines/routine-draft";
import { draftStateFromRoutine, emptyRoutineDraftState } from "../../../lib/routines/routine-draft";
import { RoutineEditor } from "../RoutineEditor";

const mocks = vi.hoisted(() => ({
  checkConnectors: vi.fn<() => Promise<RoutineConnectorCheckResult>>(),
  assignmentsList: vi.fn(async () => []),
  assignmentsReplace: vi.fn(async () => []),
}));

vi.mock("./model-settings", () => ({ RoutineModelSettings: () => null }));
vi.mock("../RoutineRunHistory", () => ({ RoutineRunHistory: () => null }));
vi.mock("../../../lib/query/rpc", () => {
  const rpc = {
    bots: { emailAddress: vi.fn(async () => null) },
    routines: {
      list: vi.fn(async () => []),
      checkConnectors: mocks.checkConnectors,
      mcpEventServers: vi.fn(async () => []),
      mcpEventTypes: vi.fn(async () => []),
    },
    mcp: {
      assignments: {
        list: mocks.assignmentsList,
        replace: mocks.assignmentsReplace,
      },
    },
    connections: {
      begin: vi.fn(),
      complete: vi.fn(),
      reconnectOrganization: vi.fn(),
    },
    capabilities: { install: vi.fn() },
  };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});

const savedRoutine = {
  id: "routine-1",
  botId: "bot-1",
  name: "Daily",
  prompt: "Summarize updates",
  crons: ["0 9 * * *"],
  timezone: "UTC",
  active: true,
  notify: true,
  inChat: false,
  webhookEnabled: false,
  githubEnabled: false,
  messageProvider: null,
  emailSenders: null,
  eventFilters: {},
  modelProvider: null,
  modelId: null,
  thinkingLevel: null,
  watch: null,
  watchState: null,
  lastRunAt: null,
  nextRunAt: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  editable: true,
} as unknown as Routine;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const onSave = vi.fn();
const onSavePaused = vi.fn();
const onGuideInChat = vi.fn();
const onOpenIntegrations = vi.fn();

function Harness({ editing, isCopy = false }: { editing: Routine | null; isCopy?: boolean }) {
  const [draft, setDraft] = useState<RoutineDraftState>(
    editing ? draftStateFromRoutine(editing) : emptyRoutineDraftState(),
  );
  const noop = vi.fn();
  return (
    <RoutineEditor
      bot={{ id: "bot-1", name: "Scout" }}
      draft={draft}
      onChange={setDraft}
      editing={editing}
      isCopy={isCopy}
      timezone="UTC"
      webhook={{ path: "/hook", secret: null, configured: false }}
      githubPath="/github"
      messageProviders={[]}
      saving={false}
      running={false}
      error={null}
      onBack={noop}
      onClose={noop}
      onSave={onSave}
      onSavePaused={onSavePaused}
      onGuideInChat={onGuideInChat}
      onOpenIntegrations={onOpenIntegrations}
      onSetActive={noop}
      onCopy={noop}
      onTestRun={noop}
      onDelete={noop}
      onEnsureWebhook={async () => {}}
      onRotateWebhook={async () => {}}
      onRevealWebhook={async () => {}}
      onHideWebhook={noop}
    />
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  vi.clearAllMocks();
  mocks.checkConnectors.mockResolvedValue({ ready: true, connectors: [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host, new QueryClient({ defaultOptions: { queries: { retry: false } } }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function render(editing: Routine | null, isCopy = false) {
  await act(async () =>
    root.render(
      <I18nProvider i18n={i18n}>
        <Harness editing={editing} isCopy={isCopy} />
      </I18nProvider>,
    ),
  );
}

const findButton = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined;

describe("Guided routine creation and pre-save connector check", () => {
  it("shows guided steps and starter templates only for a fresh routine, not an existing one or copy", async () => {
    await render(null);
    expect(host.querySelector('[data-testid="routine-create-steps"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="routine-starter-templates"]')).not.toBeNull();

    await render(savedRoutine);
    expect(host.querySelector('[data-testid="routine-create-steps"]')).toBeNull();
    expect(host.querySelector('[data-testid="routine-starter-templates"]')).toBeNull();

    await render(null, true);
    expect(host.querySelector('[data-testid="routine-create-steps"]')).toBeNull();
  });

  it("prefills from a starter template, checks connectors, blocks active save when missing, and allows Save paused", async () => {
    mocks.checkConnectors.mockResolvedValue({
      ready: false,
      connectors: [
        {
          key: "app:gmail",
          name: "Gmail",
          logo: null,
          kind: "app",
          status: "missing",
          source: "instruction",
          connectTarget: { kind: "catalog", connectorId: "composio", provider: "gmail" },
        },
      ],
    });
    await render(null);

    await act(async () => {
      findButton("Inbox brief")!.click();
    });
    // Wait for debounce + query settlement.
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="routine-connector-row"]')?.textContent).toContain(
        "Gmail",
      );
    });
    expect(host.querySelector('[data-testid="routine-starter-templates"]')).toBeNull();
    expect(host.textContent).toContain("Not connected");
    expect(host.textContent).not.toContain("app:gmail");
    const reviewText = host.querySelector('[data-testid="routine-review-summary"]')?.textContent;
    expect(reviewText).toContain("Needs connection: Gmail");
    expect(reviewText).toContain("Approvals");
    expect(reviewText).toContain("On failure");
    expect(reviewText).toContain("Active");

    await act(async () => {
      findButton("Save")!.click();
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(host.textContent).toContain(
      "Connect missing apps before turning this routine on, or save it paused for later.",
    );

    await act(async () => {
      findButton("Save paused")!.click();
    });
    expect(onSavePaused).toHaveBeenCalledTimes(1);
  });

  it("enables an unassigned MCP server inline and unblocks Save once connected", async () => {
    const queries = spaceQueries(null, null).routines;
    const mcpRoutine = {
      ...savedRoutine,
      watch: {
        kind: "mcp" as const,
        everyMinutes: 15,
        loud: false,
        mcpEvent: { serverId: "srv-1", name: "build.failed", arguments: {} },
      },
    } as Routine;
    root.queryClient.setQueryData(
      queries.checkConnectors.queryKey({
        input: {
          botId: "bot-1",
          name: "Daily",
          prompt: "Summarize updates",
          messageProvider: null,
          watch: mcpRoutine.watch,
        },
      }),
      {
        ready: false,
        connectors: [
          {
            key: "mcp_server:srv-1",
            name: "Build events",
            logo: null,
            kind: "mcp_server",
            status: "missing",
            source: "trigger",
            connectTarget: { kind: "mcp_server", serverId: "srv-1", needsAssignment: true },
          },
        ],
      },
    );
    mocks.checkConnectors.mockResolvedValue({
      ready: true,
      connectors: [
        {
          key: "mcp_server:srv-1",
          name: "Build events",
          logo: null,
          kind: "mcp_server",
          status: "connected",
          source: "trigger",
          connectTarget: null,
        },
      ],
    });

    await render(mcpRoutine);
    expect(host.textContent).toContain("Build events");
    expect(host.textContent).not.toContain("srv-1");

    await act(async () => {
      findButton("Enable")!.click();
    });
    await vi.waitFor(() => {
      expect(mocks.assignmentsReplace).toHaveBeenCalledWith({
        botId: "bot-1",
        assignments: [{ serverId: "srv-1", allowAllTools: true, allowedTools: [] }],
      });
    });
    await vi.waitFor(() => {
      expect(host.textContent).toContain("Connected");
    });

    await act(async () => {
      findButton("Save")!.click();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("offers Set up in chat from the guided starter strip", async () => {
    await render(null);
    const button = host.querySelector<HTMLButtonElement>('[data-testid="routine-guide-in-chat"]');
    expect(button?.textContent).toContain("Set up in chat");
    await act(async () => {
      button!.click();
    });
    expect(onGuideInChat).toHaveBeenCalledTimes(1);
  });
});
