import { beforeEach, expect, it, vi } from "vitest";
import { files } from "../composer/composer-disk.test-support";
import { pageCommentStore } from "./page-comment-queue";

vi.mock("../api/api", () => ({ currentApiBase: () => "https://api.example.test" }));

const comment = {
  id: "c1",
  anchor: { version: 2, start: 1, end: 9, hash: "ab12cd34", component: "Text", occurrence: 0 },
  label: "Intro",
  note: "Shorter",
};

beforeEach(() => files.clear());

it("keeps the note in memory when the phone cannot save it", () => {
  const write = vi.spyOn(files, "set").mockImplementationOnce(() => {
    throw new Error("full");
  });
  pageCommentStore.write("full", [comment]);
  write.mockRestore();
  expect(pageCommentStore.read("full")).toEqual([comment]);
});

it("keeps a page's queue across launches, and forgets it once it is empty", () => {
  expect(pageCommentStore.read("p1")).toEqual([]);
  pageCommentStore.write("p1", [comment, { ...comment, id: "c2", note: "Longer" }]);
  expect(pageCommentStore.read("p1").map((item) => item.id)).toEqual(["c1", "c2"]);
  expect(pageCommentStore.read("p2")).toEqual([]);
  pageCommentStore.write("p1", []);
  expect(pageCommentStore.read("p1")).toEqual([]);
});

it("drops a queue it cannot read instead of failing the page", () => {
  pageCommentStore.write("p1", [comment]);
  const [path] = [...files.keys()];
  files.set(path!, "not json");
  expect(pageCommentStore.read("p1")).toEqual([]);
});
