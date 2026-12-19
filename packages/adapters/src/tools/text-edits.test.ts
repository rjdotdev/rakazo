import { expect, it } from "vitest";
import { editText } from "./text-edits.js";

const text = "<Section><Text>A</Text></Section><Text>outside</Text>";
const section = { start: 0, end: "<Section><Text>A</Text></Section>".length };
const inner = { start: "<Section>".length, end: "<Section><Text>A</Text>".length };

it("keeps edits inside the allowed ranges, also after a parent range was replaced", () => {
  const edits = [
    { find: "<Section><Text>A</Text></Section>", replace: "<Text/>" },
    { find: "outside", replace: "changed" },
  ];
  const result = editText(text, edits, "edits", "the page", [section, inner]);
  expect(result).toEqual({ ok: false, error: expect.stringContaining("outside the commented") });

  const grown = [
    { find: "<Text>A</Text>", replace: "<Text>Ab</Text>" },
    { find: "Ab", replace: "Abc" },
  ];
  expect(editText(text, grown, "edits", "the page", [section, inner])).toMatchObject({ ok: true });
});
