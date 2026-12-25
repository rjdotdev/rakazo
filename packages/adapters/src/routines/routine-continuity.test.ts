import { describe, expect, it, vi } from "vitest";
import { userProgressClientNonce } from "../runs/lifecycle/user-progress.js";
import { loadRoutineContinuationNote } from "./routine-continuity.js";

const completedAt = new Date("2026-12-20T12:04:00.000Z");
const reply = { id: "reply", role: "bot", runId: "last", clientNonce: null as string | null };
const question = { kind: "ask", text: "Which branch?", status: "pending" };

function load(options: {
  status?: string;
  prompt?: string;
  clientNonce?: string;
  seen?: boolean;
  blocks?: object[];
}) {
  const prompt = options.prompt ?? "Check CI.";
  const task = { prompt: `${prompt}\n\nevent data`, routinePromptLength: prompt.length };
  const last = { id: "last", status: options.status ?? "completed", completedAt, task };
  const prisma = { run: { findFirst: vi.fn(async () => last) } };
  return loadRoutineContinuationNote(
    prisma as never,
    { id: "run", routineId: "routine", threadId: "thread", userId: "user" },
    {
      instructions: "Check CI.",
      now: new Date("2026-12-20T12:10:00.000Z"),
      messages: [
        { ...reply, clientNonce: options.clientNonce ?? null, blocks: options.blocks ?? [] },
      ] as never,
      history:
        options.seen === false ? [] : [{ id: "reply", role: "assistant", content: "Green." }],
    },
  );
}

describe("loadRoutineContinuationNote", () => {
  it("says when the last run finished", async () => {
    expect(await load({})).toContain(completedAt.toISOString());
  });

  it.each([
    ["failed", { status: "failed" }],
    ["was cancelled", { status: "cancelled" }],
    ["had other instructions", { prompt: "Check deploys." }],
    ["only posted progress", { clientNonce: userProgressClientNonce("last") }],
    ["only left a question card", { blocks: [question] }],
    ["left its reply out of history", { seen: false }],
  ])("says nothing when the last run %s", async (_case, options) => {
    expect(await load(options)).toBeUndefined();
  });
});
