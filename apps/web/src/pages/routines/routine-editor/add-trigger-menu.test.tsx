// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { emptyRoutineDraftState, emptyWatchDraft } from "../../../lib/routines/routine-draft";
import { AddTriggerMenu } from "./add-trigger-menu";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it.each([
  ["When something changes", { watch: emptyWatchDraft() }],
  ["Email", { emailSenders: "owner" }],
  ["Slack message", { messageProvider: "slack" }],
  ["Microsoft Teams message", { messageProvider: "teams" }],
  ["Git event", { githubEnabled: true }],
  ["Webhook", { webhookEnabled: true }],
])(
  "turns Use my computer off when %s is added, since the server refuses it then",
  async (label, added) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const draft = { ...emptyRoutineDraftState(), useComputer: true };
    const onChange = vi.fn();
    const onSelectWebhookPreset = vi.fn();
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root.render(
        <AddTriggerMenu
          draft={draft}
          onChange={onChange}
          fieldId="routine"
          messageProviders={["slack", "teams"]}
          emailAvailable
          webhookConfigured
          onEnsureWebhook={async () => undefined}
          onSelectWebhookPreset={onSelectWebhookPreset}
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

it("offers one disabled chat message trigger when no chat app is enabled", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <AddTriggerMenu
        draft={emptyRoutineDraftState()}
        onChange={vi.fn()}
        fieldId="routine"
        messageProviders={[]}
        emailAvailable
        webhookConfigured
        onEnsureWebhook={async () => undefined}
        onSelectWebhookPreset={vi.fn()}
      />,
    ),
  );
  const button = [...document.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("Add trigger"),
  )!;
  await act(async () => button.click());
  const messageItems = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter(
    (node) => node.textContent?.includes("message"),
  );
  expect(messageItems.map((node) => node.textContent)).toEqual(["Chat message"]);
  expect(messageItems[0]?.getAttribute("aria-disabled")).toBe("true");
  await act(async () => root.unmount());
});

it("opens webhook presets and selects one while turning Use my computer off", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const draft = { ...emptyRoutineDraftState(), useComputer: true };
  const onChange = vi.fn();
  const onSelectWebhookPreset = vi.fn();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <AddTriggerMenu
        draft={draft}
        onChange={onChange}
        fieldId="routine"
        messageProviders={[]}
        emailAvailable
        webhookConfigured
        onEnsureWebhook={async () => undefined}
        onSelectWebhookPreset={onSelectWebhookPreset}
      />,
    ),
  );
  const button = [...document.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("Add trigger"),
  )!;
  await act(async () => button.click());
  const submenu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
    node.textContent?.includes("Webhook preset"),
  )!;
  await act(async () => submenu.click());
  const pagerduty = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
    node.textContent?.includes("PagerDuty"),
  )!;
  await act(async () => pagerduty.click());
  expect(onSelectWebhookPreset).toHaveBeenCalledWith("pagerduty");
  expect(onChange).toHaveBeenCalledWith({ ...draft, webhookEnabled: true, useComputer: false });
  await act(async () => root.unmount());
});
