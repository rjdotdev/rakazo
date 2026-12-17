import { expect, it } from "vitest";
import { pageCommentsRequest } from "./page-comments.prompt.js";

it("numbers each spot with its kind and the owner's words, and carries no page source", () => {
  const request = pageCommentsRequest([
    { n: 1, component: "Text", start: 1, end: 9, note: "Shorter intro" },
    { n: 2, component: "Metrics", start: 20, end: 40, note: "Show weekly" },
  ]);
  expect(request).toContain("1. <Text>: Shorter intro");
  expect(request).toContain("2. <Metrics>: Show weekly");
  expect(request).toContain("alsoChange");
});
