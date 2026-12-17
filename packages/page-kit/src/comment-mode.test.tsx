// @vitest-environment jsdom
import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { pageElements } from "./anchors.js";
import { pageViewerCode } from "./compile.js";

const SOURCE = `export default function App() {
  return (
    <Page title="Budget">
      <Section title="Spending">
        <Table columns={["Month", "Spend"]} rows={[["Oct", "$3,340"], ["Nov", "$3,180"]]} />
        <Text>Rent is due on the first.</Text>
      </Section>
    </Page>
  );
}
`;
const CHANGED = SOURCE.replace("Rent is due on the first.", "Rent is due on the 5th.");

function runInlineScripts() {
  const append = document.head.append.bind(document.head);
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    for (const node of nodes) if (node instanceof HTMLScriptElement) new Function(node.text)();
    append(...nodes);
  });
}

const fromHost = (data: object) =>
  act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));
    await flush();
  });

it("turns a click into a source anchor, follows it, and flashes what a swap changed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  runInlineScripts();
  const posted: Record<string, unknown>[] = [];
  vi.spyOn(window.parent, "postMessage").mockImplementation((message: unknown) => {
    posted.push(message as Record<string, unknown>);
  });
  document.body.innerHTML = '<div id="root"></div>';
  await import("./runtime.js");
  const mount = (window as unknown as { RakazoPage: { mount: (boot: object) => void } }).RakazoPage;
  await act(async () => {
    mount.mount({ code: pageViewerCode(SOURCE), theme: "light", errorTitle: "Broken" });
    await flush();
  });
  const picks = () => posted.filter((message) => message.type === "rakazo-page:comment-pick");
  const elements = pageElements(SOURCE);
  const range = (name: string) => elements.find((element) => element.name === name)!;
  const click = (target: Element) =>
    act(async () => {
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await flush();
    });

  await click(document.querySelector(".rk-text")!);
  expect(picks()).toHaveLength(0);

  await fromHost({ type: "rakazo-page:comment-mode", on: true });
  await click(document.querySelector(".rk-text")!);
  expect(picks()).toHaveLength(1);
  const text = range("Text");
  expect(picks()[0]).toMatchObject({
    anchor: { start: text.start, end: text.end, hash: text.hash, occurrence: 0 },
    label: "Rent is due on the first.",
  });

  const outline = () => document.querySelector(".rk-pick")?.hasAttribute("data-show");
  const line = document.querySelector(".rk-text")!;
  line.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
  expect(outline()).toBe(true);
  line.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
  expect(outline()).toBe(false);

  getSelection()?.selectAllChildren(document.querySelector(".rk-text")!);
  await click(document.querySelector("tbody td")!);
  expect(picks()).toHaveLength(1);
  document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

  await click(document.querySelectorAll("tbody tr")[1]!.querySelector("td")!);
  const table = range("Table");
  expect(picks()[1]).toMatchObject({
    anchor: { start: table.start, end: table.end, hash: table.hash, occurrence: 0 },
  });
  const rowPath = (picks()[1]!.anchor as { path: number[] }).path;
  expect(rowPath.at(-1)).toBe(1);

  const track = {
    id: "a",
    n: 1,
    state: "queued",
    label: picks()[1]!.label,
    ...(picks()[1]!.anchor as object),
  };
  await fromHost({
    type: "rakazo-page:comment-track",
    anchors: [
      track,
      { ...track, id: "gone", n: 2, hash: "deadbeef", start: 1, end: 2, component: "Gone" },
    ],
  });
  await vi.waitFor(() =>
    expect(posted.at(-1)).toMatchObject({
      type: "rakazo-page:comment-rects",
      rects: { a: { x: 0, y: 0, width: 0, height: 0 }, gone: null },
    }),
  );

  const badges = document.querySelectorAll<HTMLElement>(".rk-badge");
  expect([...badges].map((badge) => badge.textContent)).toEqual(["1"]);
  expect(picks()).toHaveLength(2);

  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  await fromHost({
    type: "rakazo-page:comment-track",
    anchors: [
      {
        ...track,
        ...(picks()[0]!.anchor as object),
        path: [],
        label: picks()[0]!.label,
        state: "working",
      },
    ],
  });
  await vi.waitFor(() => expect(line.hasAttribute("data-rk-bar")).toBe(true));
  await fromHost({ type: "rakazo-page:comment-track", anchors: [track] });
  await vi.waitFor(() => expect(line.hasAttribute("data-rk-bar")).toBe(false));

  await fromHost({ type: "rakazo-page:swap", code: pageViewerCode(CHANGED), images: {} });
  expect(document.querySelector(".rk-text")?.textContent).toBe("Rent is due on the 5th.");
  expect(document.querySelectorAll(".rk-flash")).toHaveLength(1);

  const real = Element.prototype.getBoundingClientRect;
  const layout = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    if (this.tagName !== "TR") return real.call(this);
    return new DOMRect(0, 10 * [...(this.parentElement?.children ?? [])].indexOf(this), 100, 8);
  });
  const reordered = CHANGED.replace(
    '["Oct", "$3,340"], ["Nov", "$3,180"]',
    '["Nov", "$3,180"], ["Oct", "$3,340"]',
  );
  const before = posted.length;
  await fromHost({ type: "rakazo-page:swap", code: pageViewerCode(reordered), images: {} });
  await vi.waitFor(() =>
    expect(
      posted
        .slice(before)
        .filter((message) => message.type === "rakazo-page:comment-rects")
        .at(-1),
    ).toMatchObject({ rects: { a: null } }),
  );

  await fromHost({
    type: "rakazo-page:swap",
    code: pageViewerCode(reordered.replace("$3,340", "$3,400")),
    images: {},
  });
  expect(
    document
      .querySelectorAll<HTMLElement>(".rk-flash")
      .item(document.querySelectorAll(".rk-flash").length - 1).style.top,
  ).toBe("4px");
  layout.mockRestore();

  await fromHost({ type: "rakazo-page:comment-mode", on: false });
  await click(document.querySelector(".rk-text")!);
  expect(picks()).toHaveLength(2);
});
