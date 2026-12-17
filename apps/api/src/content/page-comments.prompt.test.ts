import { expect, it } from "vitest";
import { pageCommentOutcomes, pageCommentsRequest } from "./page-comments.prompt.js";

const ids = ["a", "b", "c"];

it("reads what the bot reported for each comment and leaves its words without those lines", () => {
  const reply = [
    "Moved the chart to daily.",
    "1: changed",
    "2: answered - It already shows every day, so I left it.",
    "3: could not",
  ].join("\n");
  expect(pageCommentOutcomes(reply, ids)).toEqual({
    text: "Moved the chart to daily.",
    outcomes: [
      { id: "a", outcome: "changed", text: "" },
      { id: "b", outcome: "answered", text: "It already shows every day, so I left it." },
      { id: "c", outcome: "could-not", text: "" },
    ],
  });
});

it("never guesses: a comment the bot did not report, or a number it was not given, is left out", () => {
  expect(pageCommentOutcomes("Done.\n2: changed\n9: changed", ids)).toEqual({
    text: "Done.\n9: changed",
    outcomes: [{ id: "b", outcome: "changed", text: "" }],
  });
});

it("asks for a note about the whole page without a block, and marks one asked before", () => {
  const request = pageCommentsRequest(3, [
    { component: null, label: "", note: "Shorter intro", start: 0, end: 0, excerpt: "" },
    {
      component: "Text",
      label: "x",
      note: "Do it",
      start: 1,
      end: 9,
      excerpt: "<Text/>",
      again: true,
    },
  ]);
  expect(request).toContain("1. About the whole page: Shorter intro");
  expect(request).toContain("(asked before; make the change this time) Do it");
  expect(request).toContain("N: could not");
});
