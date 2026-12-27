// @vitest-environment jsdom
import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { pageViewerCode } from "./compile.js";
import { markPageSource, pageSourceMarks } from "./page-marks.js";

const SOURCE = `const line = (text) => <Text>{text}</Text>;
const Stat = ({ label }) => <Callout>{label}</Callout>;
export default function App() {
  return (
    <Page title="Budget" summary="Autumn">
      <Section heading="Spending">
        <Table columns={["Month", "Spend"]} rows={[["Oct", "$3,340"], ["Nov", "$3,180"]]} />
        <Text>Rent is due on **the first**.</Text>
        <button onClick={() => { window.pressed = true; }}>Pay</button>
        <Stat label="Open" />
        <Stat label="Closed" />
        <Bars bars={[{ label: "Heating", value: 3 }, { label: "Water", value: 1 }]} />
        {line("Rent")}
        {line("Food")}
        {["Ada", "Ben"].map((name) => <Text key={name}>{name}</Text>)}
      </Section>
    </Page>
  );
}
`;

type Message = Record<string, unknown> & { type: string };
const posted: Message[] = [];
const picks = () => posted.filter((message) => message.type === "rakazo-page:comment-pick");
const places = () =>
  posted.filter((message) => message.type === "rakazo-page:comment-places").at(-1)?.places;
const marks = await pageSourceMarks(SOURCE);
const markOf = (code: string) => {
  const { start, end, hash } = marks.find((mark) => SOURCE.startsWith(code, mark.start))!;
  return { start, end, hash };
};
const send = (data: object) =>
  act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));
    await flush();
  });
const click = (target: Element) =>
  act(async () => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await flush();
  });
const mode = (on: boolean, items: object[] = []) =>
  send({ type: "rakazo-page:comments", on, items });
const find = (text: string) =>
  [...document.querySelectorAll("#root *")].filter((el) => el.textContent?.includes(text)).at(-1)!;

beforeAll(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Plain functions, since mocks are restored after each test and this page stays mounted.
  window.scrollTo = () => {};
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  window.parent.postMessage = (message: unknown) => {
    posted.push(message as Message);
  };
  const append = document.head.append.bind(document.head);
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    for (const node of nodes) if (node instanceof HTMLScriptElement) new Function(node.text)();
    append(...nodes);
  });
  document.body.innerHTML = '<div id="root"></div>';
  await import("./runtime.js");
  await act(async () => {
    window.RakazoPage!.mount({
      code: pageViewerCode((await markPageSource(SOURCE))!.source),
      theme: "light",
      errorTitle: "Broken",
      review: true,
      commentLabel: "Cite",
      partCommentLabel: "Comment",
    });
    await flush();
  });
});
afterEach(async () => {
  await mode(false);
  posted.length = 0;
  getSelection()?.removeAllRanges();
});

it("leaves clicks to the page until it is on, and takes them while it is", async () => {
  const button = find("Pay");
  await click(button);
  expect(window).toHaveProperty("pressed", true);
  Reflect.deleteProperty(window, "pressed");
  expect(picks()).toHaveLength(0);

  await mode(true);
  await click(button);
  expect(window).not.toHaveProperty("pressed");
  expect(picks()).toHaveLength(1);
});

it("picks a block, a row inside one, the title and one copy of a repeated block", async () => {
  await mode(true);
  await click(find("the first"));
  expect(picks().at(-1)).toMatchObject({
    spot: { ...markOf("<Text>Rent is"), text: expect.stringContaining("Rent is due on") },
  });
  await click(find("$3,180"));
  const row = picks().at(-1)!;
  expect(row).toMatchObject({ spot: { ...markOf("<Table"), text: "Nov $3,180" } });
  expect((row.path as number[]).length).toBeGreaterThan(0);

  await click(find("Budget"));
  const title = SOURCE.indexOf('"Budget"');
  expect(picks().at(-1)).toMatchObject({ spot: { start: title, text: "Budget" } });

  // One component draws both, so the comment goes to the place that uses it.
  await click(find("Closed"));
  expect(picks().at(-1)).toMatchObject({ spot: { ...markOf('<Stat label="Closed"') } });
  expect(picks().at(-1)!.spot).not.toHaveProperty("repeat");
  // A helper called twice has no element of its own at each call, so its block is picked.
  await click(find("Food"));
  expect(picks().at(-1)).toMatchObject({ spot: { ...markOf("<Text>{text}"), text: "Food" } });
  // A loop has one place in the source, so the comment says which of its copies was meant.
  await click(find("Ben"));
  expect(picks().at(-1)).toMatchObject({
    spot: { ...markOf("<Text key"), repeat: 1, text: "Ben" },
  });
});

it("picks a whole chart when the bar in it has no box to draw around", async () => {
  await mode(true);
  await click(find("Heating"));
  expect(picks().at(-1)).toMatchObject({ spot: markOf("<Bars") });
  expect(picks().at(-1)).not.toHaveProperty("path");
});

it("outlines the commented places, follows them, and says when one is not there", async () => {
  await mode(true);
  await click(find("$3,180"));
  const { spot, path } = picks().at(-1)! as unknown as { spot: object; path: number[] };
  await mode(true, [
    { id: "row", ...spot, path },
    { id: "gone", start: 1, end: 2, hash: "deadbeef" },
  ]);
  expect(places()).toEqual([
    { id: "row", rect: { x: 0, y: 0, width: 0, height: 0 } },
    { id: "gone", rect: null },
  ]);
  expect(document.querySelectorAll(".rk-commented")).toHaveLength(1);
  await mode(false);
  expect(document.querySelectorAll(".rk-commented")).toHaveLength(0);
});

it("picks selected words with the button, not with the click that ends the selection", async () => {
  await mode(true);
  const text = find("the first");
  getSelection()!.selectAllChildren(text);
  await click(text);
  expect(picks()).toHaveLength(0);
  const button = document.querySelector<HTMLButtonElement>(".rk-selection-comment")!;
  await act(async () => button.click());
  expect(picks()).toHaveLength(1);
  expect(picks()[0]).toMatchObject({
    words: true,
    spot: { ...markOf("<Text>Rent is"), text: "the first" },
  });
  expect(posted.some((message) => message.type === "rakazo-page:comment")).toBe(false);
});

it("keeps words that run on into the next block to the block they start in", async () => {
  await mode(true);
  const text = find("the first");
  const range = document.createRange();
  range.setStart(text.firstChild!, 0);
  range.setEnd(find("Closed"), 0);
  getSelection()!.removeAllRanges();
  getSelection()!.addRange(range);
  await click(text);
  const button = document.querySelector<HTMLButtonElement>(".rk-selection-comment")!;
  await act(async () => button.click());
  expect(picks()).toHaveLength(1);
  expect(picks()[0]).toMatchObject({
    words: true,
    spot: { ...markOf("<Text>Rent is"), text: expect.stringMatching(/^the first/) },
  });
  expect((picks()[0]!.spot as { text: string }).text).not.toContain("Open");
});

it("shows the outline under the pointer only while it points at a block", async () => {
  await mode(true);
  const shown = () => document.querySelector(".rk-pick")!.hasAttribute("data-show");
  const text = find("the first");
  text.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
  expect(shown()).toBe(true);
  text.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
  expect(shown()).toBe(false);
});

it("outlines what changed once a new version took over", async () => {
  await send({
    type: "rakazo-page:resume",
    top: 0,
    changed: [markOf("<Text>Rent is"), { start: "x" }],
  });
  await vi.waitFor(() => expect(document.querySelectorAll(".rk-changed")).toHaveLength(1));
  await send({ type: "rakazo-page:resume", changed: [{ ...markOf("<Text key"), repeat: 1 }] });
  expect(document.querySelectorAll(".rk-changed")).toHaveLength(2);
});

it("passes the shortcut on, since the app never sees keys pressed in the page", () => {
  const press = (key: string) =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key, ctrlKey: true, shiftKey: true, bubbles: true }),
    );
  press("x");
  press("C");
  expect(posted.filter((message) => message.type === "rakazo-page:comment-key")).toHaveLength(1);
});
