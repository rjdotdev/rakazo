// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { flush } from "@rakazo/core/test-async";
import type { ComponentProps } from "react";
import { act, createRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../billing/SubscriptionGate", () => ({
  useBilling: () => ({ status: null, showPlans: () => {} }),
}));

import {
  composerBlocksRequiredReload,
  readDraftCitations,
  subscribeDraftCitations,
  writeDraftCitations,
} from "../../lib/composer/composer-draft";
import type { PageSession } from "../../lib/pages/pages";
import { createPageSession, PagesProvider } from "../../lib/pages/pages";
import { Composer } from "../../pages/shell/composer/composer";
import { PageEditRow } from "./PageEditRow";
import { usePageCommenting } from "./use-page-commenting";

const KEY = "bot:commenting";
const code = (first: string) => `"data-rk": "0:10:${first}:Text", "data-rk": "20:30:bbbbbbbb:Text"`;
type Page = NonNullable<Parameters<typeof usePageCommenting>[0]>;
const plan: Page = {
  id: "p1",
  title: "Plan",
  code: code("aaaaaaaa"),
  version: 1,
  botId: "bot-1",
  groupId: null,
};

let root: Root;
let container: HTMLElement;
let session: PageSession;
let view: ReturnType<typeof usePageCommenting>;
let onSend: ReturnType<typeof vi.fn>;

function Commenting({ page }: { page: Page }) {
  view = usePageCommenting(page, session);
  return (
    <>
      {view.toggle}
      {view.layer}
    </>
  );
}

function render(page = plan, chat = "first", open = true) {
  return act(async () => {
    root.render(
      <PagesProvider value={{ open: () => {}, session }}>
        {open ? <Commenting page={page} /> : null}
        <PageEditRow pageId="p1" session={session}>
          <Composer
            key={chat}
            artifactTarget={{ botId: "bot-1" }}
            running={false}
            pendingAttachments={[]}
            attachmentNotice={null}
            sendError={null}
            onOpenModels={() => {}}
            onOpenConnections={() => {}}
            onOpenBilling={() => {}}
            runError={null}
            runErrorId={null}
            onRunErrorPresented={() => {}}
            onDismissError={() => {}}
            sending={false}
            stopping={false}
            fileInputRef={createRef()}
            onAttachmentPick={() => true}
            onRemoveAttachment={() => {}}
            onSend={onSend as unknown as ComponentProps<typeof Composer>["onSend"]}
            onStop={async () => {}}
            draftKey={KEY}
            enterToSend
          />
        </PageEditRow>
      </PagesProvider>,
    );
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  i18n.load("en", {});
  i18n.activate("en");
  onSend = vi.fn(async () => true);
  session = createPageSession();
  session.comments.attach({
    chat: { botId: "bot-1", faces: [{ id: "bot-1", color: "#000000" }] },
    read: () => readDraftCitations(KEY) ?? NONE,
    subscribe: (listener) => subscribeDraftCitations(KEY, listener),
    write(next, edited) {
      writeDraftCitations(KEY, next);
      if (edited) session.comments.edited(KEY);
    },
  });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await render();
});
const NONE: never[] = [];

afterEach(async () => {
  await act(async () => root.unmount());
  writeDraftCitations(KEY, []);
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent === label,
  );
const click = (label: string) =>
  act(async () => {
    button(label)!.click();
    await flush();
  });
const box = () => container.querySelector<HTMLInputElement>('input[placeholder="Add a comment"]');
const type = (text: string, field = box()!) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const key = (name: string, init: KeyboardEventInit = {}) =>
  act(async () => {
    box()!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, ...init }));
  });
const submit = () =>
  act(async () => {
    box()!.form!.requestSubmit();
  });
const spot = (start: number) =>
  start
    ? { start, end: 30, hash: "bbbbbbbb", text: "Second" }
    : { start, end: 10, hash: "aaaaaaaa", text: "First" };
const pick = (start: number) =>
  act(async () => {
    view.frame!.act({
      type: "rakazo-page:comment-pick",
      spot: spot(start),
      rect: { x: 5, y: 5, width: 100, height: 40 },
    });
  });
const waiting = () => readDraftCitations(KEY)?.map((item) => item.comment);
async function add(start: number, text: string) {
  await pick(start);
  await type(text);
  await submit();
}

it("queues comments on parts of the page and sends them with the next message", async () => {
  await pick(0);
  expect(box()).toBeNull();
  await click("Comment");
  expect(container.textContent).toContain("Click anything to comment");
  await pick(0);
  expect(button("Add comment")!.disabled).toBe(true);
  await key("Enter", { isComposing: true });
  await type("Shorter");
  await submit();
  await add(20, "Warmer");
  expect(waiting()).toEqual(["Shorter", "Warmer"]);
  expect(composerBlocksRequiredReload()).toBe(true);
  expect(view.frame!.message).toMatchObject({ on: true, items: [{ start: 0 }, { start: 20 }] });

  await click("Send");
  const [text, , , , pageEdit] = onSend.mock.calls[0]!;
  expect(text).toContain("> First\n\nShorter");
  expect(pageEdit).toEqual({ pageId: "p1", spots: [spot(0), spot(20)] });
  expect(waiting()).toBeUndefined();
  expect(button("Comment")!.getAttribute("aria-pressed")).toBe("false");

  // The version it brings starts where the old one was, with both parts outlined.
  view.frame!.receive({ type: "rakazo-page:scroll", top: 90 });
  await render({ ...plan, version: 2, code: code("cccccccc") });
  expect(view.onTakeOver!()).toMatchObject({
    type: "rakazo-page:resume",
    top: 90,
    changed: [{ start: 0 }, { start: 20 }],
  });
});

it("edits and removes a comment from the page, and Escape closes the box before the mode", async () => {
  await click("Comment");
  await add(0, "Shorter");
  await act(async () => {
    view.frame!.receive({
      type: "rakazo-page:comment-places",
      places: [
        {
          id: (view.frame!.message as { items: { id: string }[] }).items[0]!.id,
          rect: { x: 5, y: 5, width: 100, height: 40 },
        },
      ],
    });
  });
  await click("Edit comment: Shorter");
  expect(box()!.value).toBe("Shorter");
  await type("Much shorter");
  await key("Escape");
  expect(box()).toBeNull();
  expect(waiting()).toEqual(["Shorter"]);
  await click("Edit comment: Shorter");
  await type("Much shorter");
  await submit();
  expect(waiting()).toEqual(["Much shorter"]);
  await click("Edit comment: Much shorter");
  await click("Remove comment");
  expect(waiting()).toBeUndefined();

  await act(async () => expect(view.onEscape()).toBe(true));
  expect(button("Comment")).toBeDefined();
  expect(view.onEscape()).toBe(false);
});

it("keeps a note still being typed when the others go out", async () => {
  await click("Comment");
  await add(0, "Shorter");
  await pick(20);
  await type("Half a thou");
  await click("Send");
  expect(box()!.value).toBe("Half a thou");
  expect(button("Done commenting")).toBeDefined();
  expect(composerBlocksRequiredReload()).toBe(true);
  await render(plan, "first", false);
  expect(waiting()).toEqual(["Half a thou"]);
});

it("keeps the words of a comment whose part is gone, and moves it to the part picked next", async () => {
  await click("Comment");
  await add(0, "Shorter");
  await render({ ...plan, version: 2, code: code("cccccccc") });
  expect(waiting()).toEqual(["Shorter"]);
  expect(container.textContent).toContain("A commented part changed.");
  expect(button("Send")!.disabled).toBe(true);

  await act(async () => session.comments.pickAgain(readDraftCitations(KEY)![0]!));
  await pick(20);
  expect(box()!.value).toBe("Shorter");
  await submit();
  expect(readDraftCitations(KEY)).toMatchObject([{ comment: "Shorter", pick: { spot: spot(20) } }]);
  expect(button("Send")!.disabled).toBe(false);
});

it("repeats a send whose answer was lost as the same message until the comments change", async () => {
  await click("Comment");
  await add(0, "Shorter");
  onSend.mockResolvedValue(false);
  await click("Send");
  expect(waiting()).toEqual(["Shorter"]);
  // Leaving the chat takes the composer with it, and the page may have changed by then.
  await render(plan, "again", false);
  await render({ ...plan, version: 2, code: code("cccccccc") }, "again");
  await click("Send");
  const nonces = () => onSend.mock.calls.map((call) => call[2]);
  expect(nonces()[1]).toBe(nonces()[0]);

  await render(plan, "again");
  await click("Comment");
  await add(20, "Warmer");
  await click("Send");
  expect(nonces()[2]).not.toBe(nonces()[0]);
});

it("says the bot is editing the page, then what it did", async () => {
  const asked = {
    role: "user",
    runId: "run-1",
    blocks: [{ kind: "page_edit", pageId: "p1", version: 1, spots: [spot(0)] }],
  };
  const reply = { role: "bot", runId: "run-1", blocks: [{ kind: "text", text: "Done. Shorter." }] };
  const show = (messages: object[], runs: object[]) =>
    act(async () => session.comments.activity.set({ messages, runs } as never));
  // A page opened later says nothing about an old reply.
  await show([asked, reply], []);
  expect(container.textContent).not.toContain("Done. Shorter.");
  await show([asked], [{ id: "run-1", botId: "bot-1", status: "running" }]);
  expect(container.textContent).toContain("Editing the page...");
  await show([asked], [{ id: "run-1", botId: "bot-1", status: "waiting_input" }]);
  expect(container.textContent).toContain("Waiting for your answer in the chat");
  await show([asked, reply], []);
  expect(container.textContent).toContain("Done. Shorter.");
});

it("offers comments only for a page of the chat whose composer is on screen", async () => {
  await render({ ...plan, botId: "bot-2" });
  expect(button("Comment")).toBeUndefined();
  await render({ ...plan, code: "" });
  expect(button("Comment")).toBeUndefined();
});
