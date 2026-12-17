import { expect, it, vi } from "vitest";
import { runConfirmedPageAction } from "./page-actions";

const shown = {
  label: "Add row",
  does: "Sheets append",
  details: [],
  confirmation: "c".repeat(64),
  consent: null,
};

function steps(
  consent: typeof shown.consent | { label: string; does: string }[],
  answers: boolean[],
) {
  const order: string[] = [];
  const ask = vi.fn(async (kind: string) => {
    order.push(`ask ${kind}`);
    return answers.shift() ?? false;
  });
  return {
    order,
    ask,
    input: {
      preview: async () => ({ ...shown, consent }),
      allow: async () => order.push("allow"),
      run: async (confirmation: string) => {
        order.push(confirmation === shown.confirmation ? "run" : "run with another");
        return {};
      },
      ask,
      onRunning: () => order.push("running"),
    },
  };
}

it("allows the page's actions as a set before the first run, then confirms the run", async () => {
  const { order, input } = steps([{ label: "Add row", does: "Sheets append" }], [true, true]);
  expect(await runConfirmedPageAction(input)).toMatchObject({ label: "Add row" });
  expect(order).toEqual(["ask allow", "allow", "ask run", "running", "run"]);
});

it("runs nothing when the owner says no, at either step", async () => {
  const first = steps([{ label: "Add row", does: "Sheets append" }], [false]);
  expect(await runConfirmedPageAction(first.input)).toBeNull();
  expect(first.order).toEqual(["ask allow"]);
  const second = steps(null, [false]);
  expect(await runConfirmedPageAction(second.input)).toBeNull();
  expect(second.order).toEqual(["ask run"]);
});
