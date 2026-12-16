// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { RoutineDraftState } from "../../../lib/routines/routine-draft";
import {
  emptyRoutineDraftState,
  emptyWatchDraft,
  eventFiltersFromDraft,
} from "../../../lib/routines/routine-draft";
import { AddTriggerMenu } from "./add-trigger-menu";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it.each([
  ["When something changes", { watch: emptyWatchDraft() }],
  ["Email", { emailSenders: "owner" }],
  ["Slack message", { messageProvider: "slack" }],
  ["Git event", { githubEnabled: true }],
  ["Webhook", { webhookEnabled: true }],
])(
  "turns Use my computer off when %s is added, since the server refuses it then",
  async (label, added) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const draft = { ...emptyRoutineDraftState(), useComputer: true };
    const onChange = vi.fn();
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root.render(
        <AddTriggerMenu
          draft={draft}
          onChange={onChange}
          fieldId="routine"
          messageProviders={["slack"]}
          emailAvailable
          webhookConfigured
          onEnsureWebhook={async () => undefined}
        />,
      ),
    );
    const button = [...document.querySelectorAll("button")].find((node) =>
      node.textContent?.includes("Add trigger"),
    )!;
    await act(async () => button.click());
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
      node.textContent?.includes(label),
    )!;
    await act(async () => item.click());
    expect(onChange).toHaveBeenCalledWith({ ...draft, ...added, useComputer: false });
    await act(async () => root.unmount());
  },
);

async function openMenu(
  messageProviders: string[],
  messageProvider: string | null = null,
  more: Partial<RoutineDraftState> = {},
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const draft = { ...emptyRoutineDraftState(), messageProvider, ...more };
  const onChange = vi.fn();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <AddTriggerMenu
        draft={draft}
        onChange={onChange}
        fieldId="routine"
        messageProviders={messageProviders}
        emailAvailable
        webhookConfigured
        onEnsureWebhook={async () => undefined}
      />,
    ),
  );
  const button = [...document.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("Add trigger"),
  )!;
  await act(async () => button.click());
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  return { draft, onChange, items, root };
}

it("offers a message trigger for each connected chat app, named after it", async () => {
  const { draft, onChange, items, root } = await openMenu(["slack", "teams"]);
  const labels = items.map((node) => node.textContent);
  expect(labels).toContain("Slack message");
  expect(labels).toContain("Microsoft Teams message");
  expect(labels).not.toContain("Chat message");
  await act(async () =>
    items.find((node) => node.textContent === "Microsoft Teams message")!.click(),
  );
  expect(onChange).toHaveBeenCalledWith({ ...draft, messageProvider: "teams", useComputer: false });
  await act(async () => root.unmount());
});

it("shows one disabled Chat message item, with a screen-reader reason, when no app is connected", async () => {
  const { items, root } = await openMenu([]);
  const item = items.find((node) => node.textContent === "Chat message")!;
  expect(item.hasAttribute("data-disabled") || item.getAttribute("aria-disabled") === "true").toBe(
    true,
  );
  const reason = document.getElementById(item.getAttribute("aria-describedby")!);
  expect(reason?.textContent).toBe("No chat app is connected to this bot");
  expect(items.filter((node) => node.textContent?.includes("message"))).toHaveLength(1);
  await act(async () => root.unmount());
});

it("keeps a routine to one chat app by disabling the others once one is added", async () => {
  const { items, root } = await openMenu(["slack", "teams"], "slack");
  const disabled = items
    .filter((node) => node.textContent?.endsWith(" message"))
    .map(
      (node) => node.hasAttribute("data-disabled") || node.getAttribute("aria-disabled") === "true",
    );
  expect(disabled).toEqual([true, true]);
  await act(async () => root.unmount());
});

it("starts a newly chosen chat app without the conditions of the one removed", async () => {
  const { onChange, items, root } = await openMenu(["slack", "teams"], null, {
    savedEventFilters: { chat: { where: { from: ["U123"] } } },
    eventContains: { chat: "deploy" },
    eventWhere: { chat: { from: ["U123"] } },
  });
  await act(async () =>
    items.find((node) => node.textContent === "Microsoft Teams message")!.click(),
  );
  const next = onChange.mock.calls[0]![0] as RoutineDraftState;
  expect(next.messageProvider).toBe("teams");
  expect(eventFiltersFromDraft(next)).toEqual({ filters: {}, edited: expect.any(Boolean) });
  await act(async () => root.unmount());
});
