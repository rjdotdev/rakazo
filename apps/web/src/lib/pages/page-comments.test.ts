// @vitest-environment jsdom
import { PAGE_COMMENTS_MAX } from "@rakazo/contracts";
import { beforeEach, expect, it, vi } from "vitest";
import { readQueuedComments, writeQueuedComments } from "./page-comments";

const comment = (id: string) => ({
  id,
  anchor: { version: 1, start: 0, end: 9, hash: "ab12cd34", component: "Text", occurrence: 0 },
  label: "Water",
  note: "Make it daily",
});

beforeEach(() => localStorage.clear());

it("retains accepted notes when storage is full and persists them when it recovers", () => {
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("full");
  });
  writeQueuedComments("quota", [comment("a")]);
  blocked.mockRestore();
  writeQueuedComments("quota", [...readQueuedComments("quota"), comment("b")]);
  expect(JSON.parse(localStorage.getItem("rakazo.pageComments.quota")!)).toEqual([
    comment("a"),
    comment("b"),
  ]);
});

it("keeps each page's queue on the device, and clears it when it empties", () => {
  writeQueuedComments("page-a", [comment("1"), comment("2")]);
  expect(readQueuedComments("page-a").map((item) => item.id)).toEqual(["1", "2"]);
  expect(readQueuedComments("page-b")).toEqual([]);
  writeQueuedComments("page-a", []);
  expect(readQueuedComments("page-a")).toEqual([]);
});

it("drops a queue it cannot read, and only the notes in it that it cannot read", () => {
  localStorage.setItem("rakazo.pageComments.page-a", "{not json");
  expect(readQueuedComments("page-a")).toEqual([]);
  localStorage.setItem("rakazo.pageComments.page-a", JSON.stringify([{ id: 1 }, comment("2")]));
  expect(readQueuedComments("page-a").map((item) => item.id)).toEqual(["2"]);
  const many = Array.from({ length: PAGE_COMMENTS_MAX + 1 }, (_, index) => comment(String(index)));
  localStorage.setItem("rakazo.pageComments.page-a", JSON.stringify(many));
  expect(readQueuedComments("page-a")).toHaveLength(PAGE_COMMENTS_MAX);
});
