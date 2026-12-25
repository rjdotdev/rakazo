import { expect, it } from "vitest";
import { namedFiles } from "./named-files.js";

const list = (...paths: string[]) => paths.map((path) => ({ path: `artifacts/${path}` }));

const listed = [
  "a.png",
  "a&b.png",
  "after fix.png",
  "after_fix.png",
  "demo.mp4",
  "demo.mp4.png",
  "summary",
  "Übersicht.png".normalize("NFD"),
  "мой.png",
  "登录页面.png",
  "desktop/home.png",
  "mobile/home.png",
  "screens/my shot.png",
  "screens/wide.png",
];

it.each([
  ["All done.", []],
  ["Here is the summary", []],
  ["Saved **a.png**.", ["a.png"]],
  ["See /opt/cursor/artifacts/a.png", ["a.png"]],
  ["See https://files.example.test/artifacts/a.png?x=1", ["a.png"]],
  ["See artifacts/screens/wide.png", ["screens/wide.png"]],
  ["保存为demo.mp4", ["demo.mp4"]],
  ["请查看登录页面.png。", ["登录页面.png"]],
  ["録画はdemo.mp4です", ["demo.mp4"]],
  ["녹화본demo.mp4를 확인하세요", ["demo.mp4"]],
  ["انظر a.png وdemo.mp4", ["a.png", "demo.mp4"]],
  ["Open `screens/wide.png`", ["screens/wide.png"]],
  ["Phone: mobile/home.png", ["mobile/home.png"]],
  ["[demo](./demo.mp4)", ["demo.mp4"]],
  ["[demo](../demo.mp4) and ../../a.png", ["a.png", "demo.mp4"]],
  ["[demo](../artifacts/demo.mp4)", ["demo.mp4"]],
  ["![](after%20fix.png)", ["after fix.png"]],
  ["![](screens/my%20shot.png)", ["screens/my shot.png"]],
  ["![](%E7%99%BB%E5%BD%95%E9%A1%B5%E9%9D%A2.png)", ["登录页面.png"]],
  ["Siehe Übersicht.png".normalize("NFC"), ["Übersicht.png".normalize("NFD")]],
  ["_demo.mp4_", ["demo.mp4"]],
  ["after\\_fix.png", ["after_fix.png"]],
  ["<img alt='a&amp;b.png'>", ["a&b.png"]],
  ["demo.mp4.png", ["demo.mp4.png"]],
  ["/opt/cursor/artifacts/demo.mp4.png", ["demo.mp4.png"]],
  ["data.png, a.png.bak, my-a.png and немой.png", []],
  ["src/a.png, src/../a.png and src./a.png", []],
])("reads the files named by %j", (report, expected) => {
  expect(namedFiles(report, list(...listed))).toEqual(list(...expected));
});

it("does not choose between files that share a name, unless a path does", () => {
  const files = list("one/a.png", "two/a.png");
  expect(namedFiles("See a.png and a.png", files)).toEqual([{ ...files[0], ambiguous: true }]);
  expect(namedFiles("See a.png at artifacts/two/a.png", files)).toEqual([files[1]]);
  expect(namedFiles("See a.png at two/a.png", files)).toEqual([files[1]]);
});
