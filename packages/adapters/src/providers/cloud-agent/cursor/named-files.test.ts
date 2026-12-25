import { expect, it } from "vitest";
import { namedFiles } from "./named-files.js";

const list = (...paths: string[]) => paths.map((path) => ({ path: `artifacts/${path}` }));
const a = { path: "artifacts/a.png" };

it.each([
  ["its path", "See /opt/cursor/artifacts/a.png", list("a.png"), [a]],
  ["its name", "Saved **a.png**.", list("a.png", "b.png"), [a]],
  ["nothing", "All done.", list("a.png"), []],
  ["a longer name", "See data.png and a.png.bak", list("a.png"), []],
  ["a longer listed name", "See my a.png", list("a.png", "my a.png"), list("my a.png")],
  ["a file in some other folder", "Edited src/a.png", list("a.png"), []],
  ["an ordinary word", "Here is the summary", list("summary"), []],
])("reads a report that names %s", (_label, report, files, expected) => {
  expect(namedFiles(report, files)).toEqual(expected);
});

it("does not choose between files that share a name, unless a path does", () => {
  const files = list("one/a.png", "two/a.png");
  expect(namedFiles("See a.png and a.png", files)).toEqual([{ ...files[0], ambiguous: true }]);
  expect(namedFiles("See a.png at artifacts/two/a.png", files)).toEqual([files[1]]);
});
