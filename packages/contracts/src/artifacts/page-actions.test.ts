import { describe, expect, it } from "vitest";
import { pageActionArgs, pageActionsProblem } from "./page-actions.js";

const send = {
  label: "Send note",
  tool: "GMAIL_SEND_EMAIL",
  args: { subject: "Hi" },
  inputs: { body: { type: "text", max: 5 }, count: { type: "number", min: 1, max: 3 } },
} as const;

describe("page actions", () => {
  it("runs with the fixed arguments and only bounded inputs the action declares", () => {
    expect(pageActionArgs(send, { body: "Hello", count: 2 })).toEqual({
      args: { subject: "Hi", body: "Hello", count: 2 },
    });
    for (const values of [
      { body: "Too long", count: 2 },
      { body: "Hello", count: 4 },
      { body: "Hello" },
      { body: "Hello", count: 2, subject: "Other" },
      { body: "Hello", count: "2" },
    ] as Record<string, string | number>[]) {
      expect(pageActionArgs(send, values)).toHaveProperty("error");
    }
  });

  it("rejects declarations that are too many, misshapen or ambiguous", () => {
    expect(pageActionsProblem({ send })).toBeNull();
    expect(pageActionsProblem([])).not.toBeNull();
    expect(pageActionsProblem({ send: { label: "x" } })).not.toBeNull();
    expect(
      pageActionsProblem(Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`a${i}`, send]))),
    ).not.toBeNull();
    expect(pageActionsProblem({ send: { ...send, args: { body: "fixed" } } })).toContain(
      "both a fixed argument and an input",
    );
    const inputs = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`i${i}`, { type: "text", max: 5 }]),
      );
    expect(pageActionsProblem({ send: { ...send, args: {}, inputs: inputs(8) } })).toBeNull();
    expect(pageActionsProblem({ send: { ...send, args: {}, inputs: inputs(9) } })).toContain(
      "at most 8 inputs",
    );
    expect(
      pageActionsProblem({
        send: { ...send, inputs: { count: { type: "number", min: 5, max: 1 } } },
      }),
    ).toContain("minimum above its maximum");
  });
});
