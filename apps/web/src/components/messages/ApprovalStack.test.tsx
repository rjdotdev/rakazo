// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { useApprovalStackState } from "@rakazo/chat-ui/hooks";
import type { ThreadMessage } from "@rakazo/contracts";
import { groupTranscriptApprovalStacks, groupVoiceChats } from "@rakazo/core";
import type { ReactNode } from "react";
import { act, useEffect, useRef, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@rakazo/chat-ui/web", () => ({
  ChatMarkdown: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc: {},
  rpcForSpace: () => ({}),
  createSpaceRpc: () => ({}),
  selectedSpaceId: () => null,
}));

import { ApprovalStackHeader, ApprovalStackPeek } from "./ApprovalStack";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function makeMcpApproval(
  id: string,
  status: "pending" | "connected" | "dismissed" = "pending",
): ThreadMessage {
  return {
    id,
    threadId: "thread-1",
    seq: Number(id.slice(1)),
    role: "bot",
    runId: "run-1",
    createdAt: "2026-12-20T12:00:00.000Z",
    blocks: [
      {
        kind: "mcp_approval",
        name: `Server ${id}`,
        serverId: `server-${id}`,
        transport: "streamable_http",
        endpoint: "https://example.test/mcp",
        needsOAuth: true,
        status,
      },
    ],
  };
}

function buttonByLabel(label: string): HTMLButtonElement {
  const btn = [...container.querySelectorAll("button")].find(
    (el) => el.getAttribute("aria-label") === label || el.textContent?.trim() === label,
  );
  if (!btn) throw new Error(`Missing button: ${label}`);
  return btn;
}

function FlatHarness({
  messages,
  revealMessageId,
  onReveal,
  renderCard,
}: {
  messages: ThreadMessage[];
  revealMessageId?: string;
  onReveal?: () => void;
  renderCard: (message: ThreadMessage) => ReactNode;
}) {
  const stackState = useApprovalStackState();
  const entries = groupTranscriptApprovalStacks(groupVoiceChats(messages));
  return (
    <div>
      {entries.flatMap((entry) => {
        if (entry.kind !== "approvalStack") {
          return [
            <div
              key={entry.kind === "message" ? entry.message.id : entry.key}
              data-message-id={entry.kind === "message" ? entry.message.id : undefined}
            >
              <div className="contents">
                {entry.kind === "message" ? renderCard(entry.message) : null}
              </div>
              {null}
            </div>,
          ];
        }
        const view = stackState.viewFor(entry.messages);
        return [
          <ApprovalStackHeader
            key={entry.key}
            group={entry}
            view={view}
            revealMessageId={revealMessageId}
            onReveal={onReveal}
            onSelect={(messageId) => stackState.select(entry.messages, messageId)}
            onToggleExpanded={() => stackState.toggleExpanded(entry.messages)}
          />,
          ...entry.messages.map((message, index) => {
            const isActive = index === view.activeIndex;
            const isHidden = !view.expanded && !isActive;
            const peekCount = !view.expanded && isActive ? (entry.messages.length >= 3 ? 2 : 1) : 0;
            return (
              <div key={message.id} data-message-id={message.id} hidden={isHidden}>
                <div className={peekCount > 0 ? "relative z-[1]" : "contents"}>
                  {renderCard(message)}
                </div>
                {peekCount > 0 ? <ApprovalStackPeek layers={peekCount === 2 ? 2 : 1} /> : null}
              </div>
            );
          }),
        ];
      })}
    </div>
  );
}

it("steps through stacked MCP approvals without any bulk-approve button", async () => {
  const messages = [makeMcpApproval("m1"), makeMcpApproval("m2"), makeMcpApproval("m3")];
  await act(async () => {
    root.render(
      <FlatHarness
        messages={messages}
        renderCard={(m) => (
          <div>
            <span>{m.id}</span>
            <button type="button">Connect</button>
            <button type="button">Not now</button>
          </div>
        )}
      />,
    );
  });

  const visibleIds = () =>
    [...container.querySelectorAll<HTMLElement>("[data-message-id]")]
      .filter((el) => !el.hidden)
      .map((el) => el.dataset.messageId);

  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("1 of 3");
  expect(visibleIds()).toEqual(["m1"]);
  expect(buttonByLabel("Previous approval").disabled).toBe(true);
  expect(buttonByLabel("Next approval").disabled).toBe(false);

  const visibleButtonLabels = [...container.querySelectorAll("button")]
    .filter((b) => !b.closest("[hidden]"))
    .map((b) => b.textContent?.trim() || b.getAttribute("aria-label"));
  expect(visibleButtonLabels).toEqual([
    "Previous approval",
    "Next approval",
    "Show all",
    "Connect",
    "Not now",
  ]);

  await act(async () => buttonByLabel("Next approval").click());
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("2 of 3");
  expect(visibleIds()).toEqual(["m2"]);

  await act(async () => buttonByLabel("Next approval").click());
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("3 of 3");
  expect(buttonByLabel("Next approval").disabled).toBe(true);

  await act(async () => buttonByLabel("Previous approval").click());
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("2 of 3");

  await act(async () => buttonByLabel("Show all").click());
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe(
    "3 approvals",
  );
  expect(visibleIds()).toEqual(["m1", "m2", "m3"]);
  expect(buttonByLabel("Collapse").getAttribute("aria-expanded")).toBe("true");

  await act(async () => buttonByLabel("Collapse").click());
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("2 of 3");
  expect(visibleIds()).toEqual(["m2"]);
});

it("switches to a hidden card when requested to reveal it", async () => {
  const onReveal = vi.fn();
  await act(async () => {
    root.render(
      <FlatHarness
        messages={[makeMcpApproval("m1"), makeMcpApproval("m2")]}
        revealMessageId="m2"
        onReveal={onReveal}
        renderCard={(m) => <span>{m.id}</span>}
      />,
    );
  });

  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("2 of 2");
  expect(
    [...container.querySelectorAll<HTMLElement>("[data-message-id]")]
      .filter((el) => !el.hidden)
      .map((el) => el.dataset.messageId),
  ).toEqual(["m2"]);
  expect(onReveal).toHaveBeenCalled();
});

it("preserves setup drafts, mounts, and in-flight sign-in across singleton->stack, head resolve, and stack->singleton", async () => {
  const mounts: string[] = [];
  const unmounts: string[] = [];
  const resolvers = new Map<string, () => void>();
  const aborted: string[] = [];

  function SetupProbe({ id }: { id: string }) {
    const [draft, setDraft] = useState("");
    const [signInState, setSignInState] = useState<"idle" | "waiting" | "done">("idle");
    const controllerRef = useRef<AbortController | null>(null);
    useEffect(() => {
      mounts.push(id);
      return () => {
        unmounts.push(id);
        controllerRef.current?.abort();
      };
    }, [id]);
    return (
      <div>
        <input
          data-testid={`probe-${id}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <span data-testid={`state-${id}`}>{signInState}</span>
        <button
          type="button"
          data-testid={`signin-${id}`}
          onClick={() => {
            const controller = new AbortController();
            controllerRef.current = controller;
            controller.signal.addEventListener("abort", () => aborted.push(id));
            setSignInState("waiting");
            new Promise<void>((resolve) => {
              resolvers.set(id, resolve);
            }).then(() => {
              if (!controller.signal.aborted) setSignInState("done");
            });
          }}
        >
          Sign in {id}
        </button>
      </div>
    );
  }

  const renderState = async (messages: ThreadMessage[]) => {
    await act(async () => {
      root.render(<FlatHarness messages={messages} renderCard={(m) => <SetupProbe id={m.id} />} />);
    });
  };

  // Start as singleton m2, type draft and begin async sign-in.
  await renderState([makeMcpApproval("m2")]);
  const input = container.querySelector<HTMLInputElement>("[data-testid=probe-m2]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "client-id-m2",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    container.querySelector<HTMLButtonElement>("[data-testid=signin-m2]")!.click();
  });
  expect(container.querySelector("[data-testid=state-m2]")?.textContent).toBe("waiting");

  // Singleton -> stack on arrival (m1, m2, m3).
  await renderState([makeMcpApproval("m1"), makeMcpApproval("m2"), makeMcpApproval("m3")]);
  expect(mounts).toEqual(["m2", "m1", "m3"]);
  expect(unmounts).toEqual([]);

  // Step to m3 so selection must survive head resolution.
  await act(async () => buttonByLabel("Next approval").click());
  await act(async () => buttonByLabel("Next approval").click());
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("3 of 3");

  // Resolve head card m1 -> m1 standalone + stack [m2, m3]; m3 stays active and m2 stays mounted.
  await renderState([
    makeMcpApproval("m1", "dismissed"),
    makeMcpApproval("m2"),
    makeMcpApproval("m3"),
  ]);
  expect(unmounts).toEqual([]);
  expect(aborted).toEqual([]);
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("2 of 2");
  expect(
    [...container.querySelectorAll<HTMLElement>("[data-message-id]")]
      .filter((el) => !el.hidden)
      .map((el) => el.dataset.messageId),
  ).toEqual(["m1", "m3"]);

  // Resolve m3 -> stack dissolves to singleton m2.
  await renderState([
    makeMcpApproval("m1", "dismissed"),
    makeMcpApproval("m2"),
    makeMcpApproval("m3", "connected"),
  ]);
  expect(container.querySelector("[data-testid=approval-stack]")).toBeNull();
  expect(unmounts).toEqual([]);
  expect(aborted).toEqual([]);
  expect(container.querySelector<HTMLInputElement>("[data-testid=probe-m2]")?.value).toBe(
    "client-id-m2",
  );

  // Delayed sign-in started before every transition completes cleanly.
  await act(async () => {
    resolvers.get("m2")!();
    await Promise.resolve();
  });
  expect(container.querySelector("[data-testid=state-m2]")?.textContent).toBe("done");
});
