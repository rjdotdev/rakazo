import assert from "node:assert/strict";
import { test } from "node:test";
import { commentsToRemove } from "./new-comments.mjs";

test("flags new narration including JSX and edits inside existing blocks", () => {
  const code = [
    "// Existing prose",
    "/**",
    " * Return the label.",
    " */",
    "const label = 'Save'; // Set the label",
    "const view = <div>{/* Display the label */}{label}</div>;",
  ].join("\n");
  assert.deepEqual(
    commentsToRemove("view.tsx", code, [
      [3, 3],
      [5, 6],
    ]),
    ["view.tsx:2", "view.tsx:5", "view.tsx:6"],
  );
});

test("keeps external constraints, tooling directives, licenses and comment-shaped data", () => {
  const code = [
    "/* SPDX-License-Identifier: Apache-2.0 */",
    '/// <reference path="./types.d.ts" />',
    "// @vitest-environment jsdom",
    "// External (React): Fiber keys vary between renderers.",
    "// biome-ignore lint/style/useConst: test fixture",
    "let url = 'https://example.test';",
    "const source = `/* page-actions\\n{}\\n*/`;",
    "const marker = /\\/\\//;",
  ].join("\n");
  assert.deepEqual(commentsToRemove("view.ts", code, [[1, 8]]), []);
});
