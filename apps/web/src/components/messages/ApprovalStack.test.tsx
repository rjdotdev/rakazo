// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import type { ThreadMessage } from "@rakazo/contracts";
import { groupApprovalStacks } from "@rakazo/core";
import type { ReactNode } from "react";
import { act } from "react";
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

import { ApprovalStack } from "./ApprovalStack";
import { AskCard } from "./AskCard";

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

function makeApproval(
  id: string,
  text: string,
  status: "pending" | "answered" = "pending",
  answer?: string,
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
        kind: "ask",
        text,
        approvalEffectId: `effect-${id}`,
        status,
        ...(answer ? { answer } : {}),
        actions: [
          { id: "allow", label: "Allow once" },
          { id: "deny", label: "Deny" },
        ],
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

async function renderMessages(
  messages: ThreadMessage[],
  onAnswer: (messageId: string, answer: string) => Promise<void> = async () => undefined,
  reveal?: { id?: string; onReveal?: () => void },
) {
  const entries = groupApprovalStacks(messages);
  await act(async () => {
    root.render(
      <div>
        {entries.map((entry) =>
          entry.kind === "approvalStack" ? (
            <ApprovalStack
              key={entry.key}
              group={entry}
              revealMessageId={reveal?.id}
              onReveal={reveal?.onReveal}
              renderMessage={(message) => {
                const block = message.blocks[0];
                if (block?.kind !== "ask") return null;
                return (
                  <AskCard
                    block={block}
                    canAnswer
                    canDismiss={false}
                    onAnswer={(value) => onAnswer(message.id, value)}
                    onDismiss={async () => undefined}
                  />
                );
              }}
            />
          ) : (
            <div key={entry.message.id} data-message-id={entry.message.id}>
              {entry.message.blocks[0]?.kind === "ask" ? (
                <AskCard
                  block={entry.message.blocks[0]}
                  canAnswer
                  canDismiss={false}
                  onAnswer={(value) => onAnswer(entry.message.id, value)}
                  onDismiss={async () => undefined}
                />
              ) : null}
            </div>
          ),
        )}
      </div>,
    );
  });
}

it("steps through stacked approvals without any bulk-approve button", async () => {
  const messages = [
    makeApproval("m1", "Run first command?"),
    makeApproval("m2", "Run second command?"),
    makeApproval("m3", "Run third command?"),
  ];
  await renderMessages(messages);

  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("1 of 3");
  expect(container.textContent).toContain("Run first command?");
  expect(container.textContent).not.toContain("Run second command?");
  expect(buttonByLabel("Previous approval").disabled).toBe(true);
  expect(buttonByLabel("Next approval").disabled).toBe(false);

  const buttonLabels = [...container.querySelectorAll("button")].map(
    (b) => b.textContent?.trim() || b.getAttribute("aria-label"),
  );
  expect(buttonLabels).toEqual([
    "Previous approval",
    "Next approval",
    "Show all",
    "Allow once",
    "Deny",
  ]);

  await act(async () => buttonByLabel("Next approval").click());
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("2 of 3");
  expect(container.textContent).toContain("Run second command?");
  expect(buttonByLabel("Previous approval").disabled).toBe(false);

  await act(async () => buttonByLabel("Next approval").click());
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("3 of 3");
  expect(buttonByLabel("Next approval").disabled).toBe(true);

  await act(async () => buttonByLabel("Previous approval").click());
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("2 of 3");
});

it("expands to inspect all cards explicitly and collapses back", async () => {
  const messages = [
    makeApproval("m1", "Run first command?"),
    makeApproval("m2", "Run second command?"),
  ];
  await renderMessages(messages);

  await act(async () => buttonByLabel("Show all").click());
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe(
    "2 approvals",
  );
  expect(container.textContent).toContain("Run first command?");
  expect(container.textContent).toContain("Run second command?");
  expect(container.querySelectorAll("button")).toHaveLength(5);
  expect(buttonByLabel("Collapse").getAttribute("aria-expanded")).toBe("true");

  await act(async () => buttonByLabel("Collapse").click());
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("1 of 2");
  expect(container.textContent).not.toContain("Run second command?");
});

it("advances the stack when one card is resolved and leaves the final card unstacked", async () => {
  let messages = [
    makeApproval("m1", "Run first command?"),
    makeApproval("m2", "Run second command?"),
    makeApproval("m3", "Run third command?"),
  ];
  const answered: Array<{ messageId: string; answer: string }> = [];
  const onAnswer = async (messageId: string, answer: string) => {
    answered.push({ messageId, answer });
    messages = messages.map((m) =>
      m.id === messageId
        ? makeApproval(m.id, (m.blocks[0] as { text: string }).text, "answered", answer)
        : m,
    );
  };

  await renderMessages(messages, onAnswer);
  await act(async () => buttonByLabel("Allow once").click());
  expect(answered).toEqual([{ messageId: "m1", answer: "allow" }]);

  await renderMessages(messages, onAnswer);
  expect(container.querySelector("[data-testid=settled-approval]")?.textContent).toContain(
    "Run first command",
  );
  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("1 of 2");
  expect(container.textContent).toContain("Run second command?");

  await act(async () => buttonByLabel("Deny").click());
  expect(answered).toEqual([
    { messageId: "m1", answer: "allow" },
    { messageId: "m2", answer: "deny" },
  ]);

  await renderMessages(messages, onAnswer);
  expect(container.querySelector("[data-testid=approval-stack]")).toBeNull();
  expect(container.querySelectorAll("[data-testid=settled-approval]")).toHaveLength(2);
  expect(container.textContent).toContain("Run third command?");
});

it("switches to a hidden card when requested to reveal it", async () => {
  const messages = [
    makeApproval("m1", "Run first command?"),
    makeApproval("m2", "Run second command?"),
  ];
  const onReveal = vi.fn();
  await renderMessages(messages, undefined, { id: "m2", onReveal });

  expect(container.querySelector("[data-testid=approval-stack-count]")?.textContent).toBe("2 of 2");
  expect(container.textContent).toContain("Run second command?");
  expect(onReveal).toHaveBeenCalled();
});
