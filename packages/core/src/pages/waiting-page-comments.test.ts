import { expect, it } from "vitest";
import { createPageTakeOver, createWaitingPageComments } from "./waiting-page-comments.js";

const page = { id: "p1", title: "Plan" };
const mark = (start: number, hash: string, copies?: string[]) => ({
  start,
  end: start + 10,
  hash,
  name: "Text",
  ...(copies ? { copies } : {}),
});
const spot = (start: number, hash = "aaaaaaaa", more = {}) => ({
  start,
  end: start + 10,
  hash,
  text: `Part ${start}`,
  ...more,
});
const A = { spot: spot(0) };
const B = { spot: spot(20, "bbbbbbbb") };
const MARKS = [mark(0, "aaaaaaaa"), mark(20, "bbbbbbbb")];

function store() {
  const waiting = createWaitingPageComments();
  const add = (pick: typeof A, text: string) => {
    waiting.pick(page, pick);
    waiting.write(text);
    waiting.save();
  };
  const said = () => waiting.get().citations.map((item) => [item.comment, item.lost ?? false]);
  return { waiting, add, said };
}

it("keeps what was written during a send, and takes out only what was sent", () => {
  const { waiting, add, said } = store();
  waiting.togglePicking("p1");
  add(A, "Shorter");
  waiting.beginSend("n1");
  const sent = waiting.get().citations;
  add(B, "Warmer");
  waiting.pick(page, { spot: spot(40, "cccccccc") });
  waiting.write("Half a thou");
  waiting.accepted(sent);
  expect(said()).toEqual([["Warmer", false]]);
  expect(waiting.get()).toMatchObject({ note: { text: "Half a thou" }, picking: "p1" });
  expect(waiting.takeAsked("p2")).toEqual([]);
  expect(waiting.takeAsked("p1")).toEqual([A.spot]);
  expect(waiting.takeAsked("p1")).toEqual([]);
});

it("keeps new words for a comment that was being sent", () => {
  const { waiting, add, said } = store();
  add(A, "Shorter");
  waiting.beginSend("n1");
  const sent = waiting.get().citations;
  waiting.pick(page, A);
  waiting.write("Much shorter");
  waiting.accepted(sent);
  waiting.save();
  expect(said()).toEqual([["Much shorter", false]]);
});

it("repeats a send without an answer as the same message, also once its part changed", () => {
  const { waiting, add } = store();
  add(A, "Shorter");
  waiting.beginSend("n1", "text");
  expect(waiting.unansweredNonce("text")).toBeNull();
  waiting.failed("n1");
  waiting.follow({ id: "p1", marks: [mark(0, "dddddddd")] });
  expect(waiting.unansweredNonce("text")).toBe("n1");
  expect(waiting.unansweredNonce("other")).toBeNull();
  add(B, "Warmer");
  expect(waiting.unansweredNonce("text")).toBeNull();
});

it("lets go of a send the server refused, but not of one it may have taken", () => {
  const { waiting, add } = store();
  add(A, "Shorter");
  const fails = (status: number) => {
    waiting.beginSend("n1");
    waiting.failed("n1", Object.assign(new Error("no"), { status }));
    // The composer reports the same failure once more, without knowing why.
    waiting.failed("n1");
    return waiting.unansweredNonce("");
  };
  expect(fails(409)).toBeNull();
  expect(fails(500)).toBe("n1");
  expect(fails(503)).toBe("n1");
});

it("closes the box of a comment that is taken back in the chat", () => {
  const { waiting, add, said } = store();
  add(A, "Shorter");
  add(B, "Warmer");
  const [first, second] = waiting.get().citations;
  waiting.edit(first as never);
  waiting.write("Much shorter");
  waiting.remove(second!);
  expect(waiting.get().note?.text).toBe("Much shorter");
  waiting.remove(first!);
  expect(waiting.get().note).toBeNull();
  expect(said()).toEqual([]);
});

it("moves a comment whose part is gone to the part picked next, and keeps only one of it", () => {
  const { waiting, add, said } = store();
  add(A, "Shorter");
  waiting.edit(waiting.get().citations[0] as never);
  waiting.write("Much shorter");
  waiting.follow({ id: "p1", marks: [mark(20, "bbbbbbbb")] });
  expect(waiting.get().note?.lost).toBe(true);
  waiting.pick(page, B);
  expect(waiting.get().note).toMatchObject({ text: "Much shorter", pick: B });
  waiting.save();
  expect(said()).toEqual([["Much shorter", false]]);

  waiting.follow({ id: "p1", marks: [mark(0, "aaaaaaaa")] });
  expect(said()).toEqual([["Much shorter", true]]);
  waiting.pickAgain(waiting.get().citations[0]!);
  expect(waiting.get()).toMatchObject({ picking: "p1" });
  // Another page on screen does not take it.
  waiting.pick({ id: "p2", title: "Budget" }, B);
  expect(waiting.get().note?.text).toBe("");
  waiting.cancel();
  waiting.pickAgain(waiting.get().citations[0]!);
  waiting.pick(page, A);
  waiting.save();
  expect(waiting.get().citations).toMatchObject([{ comment: "Much shorter", pick: A }]);
});

it("picking a part that has a comment never drops a note whose own part is gone", () => {
  const { waiting, add, said } = store();
  add(B, "Warmer");
  waiting.pick(page, A);
  waiting.write("Shorter");
  waiting.follow({ id: "p1", marks: [mark(20, "bbbbbbbb")] });
  waiting.pick(page, B);
  expect(waiting.get().note?.text).toBe("Warmer");
  expect(said()).toEqual([
    ["Warmer", false],
    ["Shorter", true],
  ]);
});

it("closing the page keeps the note, waiting or still open when it cannot wait", () => {
  const { waiting, add, said } = store();
  waiting.togglePicking("p1");
  waiting.pick(page, A);
  waiting.write("Half a thou");
  waiting.closePage("p1");
  expect(said()).toEqual([["Half a thou", false]]);
  expect(waiting.get()).toMatchObject({ picking: null, note: null });
  waiting.clear();
  add({ ...A }, "One");
  waiting.pick({ id: "p2", title: "Budget" }, B);
  waiting.write("Two");
  waiting.closePage("p2");
  expect(waiting.get().note).toMatchObject({ text: "Two", refused: { otherPage: "Plan" } });
  expect(waiting.holds()).toBe(true);
});

it("a comment on one card stays with that card when the list changes", () => {
  const { waiting, add } = store();
  const card = spot(0, "aaaaaaaa", { repeat: 1, copy: "22222222" });
  add({ spot: card }, "Bigger");
  const list = (copies: string[]) =>
    waiting.follow({ id: "p1", marks: [mark(0, "aaaaaaaa", copies)] });
  list(["33333333", "11111111", "22222222"]);
  expect(waiting.get().citations[0]).toMatchObject({ pick: { spot: { repeat: 2 } } });
  list(["33333333", "11111111"]);
  expect(waiting.get().citations[0]!.lost).toBe(true);
});

it("a new version takes over where the last one was, outlining what it was asked to change", () => {
  const takeOver = createPageTakeOver();
  takeOver.opened(1, MARKS);
  takeOver.scrolled({ type: "rakazo-page:scroll", top: 90 });
  const asked = () => [A.spot];
  expect(takeOver.next(1, MARKS, asked)).toMatchObject({ top: 90, changed: [] });
  const now = [mark(0, "dddddddd"), mark(20, "bbbbbbbb")];
  expect(takeOver.next(2, now, asked)).toMatchObject({ top: 90, changed: [{ start: 0 }] });
  // Of several cards drawn by one block, only the commented one is outlined.
  const cards = [mark(0, "eeeeeeee", ["11111111", "22222222"])];
  const changed = [mark(0, "ffffffff", ["11111111", "33333333"])];
  const cardsShown = createPageTakeOver();
  cardsShown.opened(1, cards);
  const card = spot(0, "eeeeeeee", { repeat: 1, copy: "22222222" });
  expect(cardsShown.next(2, changed, () => [card]).changed).toMatchObject([{ repeat: 1 }]);
  takeOver.jump();
  expect(takeOver.next(2, now, asked)).not.toHaveProperty("top");
});
