import { describe, expect, it, vi } from "vitest";
import { connectRun, tracksRoutineItemsIn } from "./run-assembly-records.js";

type ConnectRunInput = Parameters<typeof connectRun>;

describe("connecting a run", () => {
  it("does not leave a failed tool discovery unhandled when a setup step throws before it is awaited", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const hold = {
        deps: {
          events: { append: async () => undefined },
          // A vi.fn rejection is observed by the spy itself and could never go unhandled.
          connector: { discoverTools: () => Promise.reject(new Error("discovery failed")) },
        },
        run: { spaceId: "space-1", userId: "user-1", trigger: "user", routineId: null },
        runId: "run-1",
        fence: 1,
        computerLease: null,
        lease: { valid: true },
        abort: { controller: null },
      } as unknown as ConnectRunInput[1];
      const records = {
        bot: { id: "bot-1" },
        thread: { id: "thread-1" },
        configuredMemory: null,
        storedConnections: [],
      } as unknown as ConnectRunInput[2]["records"];

      const connected = await connectRun(
        { executorDeps: {} } as unknown as ConnectRunInput[0],
        hold,
        { records },
      );
      // The steps that read history run here; one of them throwing leaves discovery unawaited.
      await new Promise((resolve) => setImmediate(resolve));

      expect(unhandled).not.toHaveBeenCalled();
      // The step that does await discovery still fails setup with its error.
      await expect(connected.discoveredPromise).rejects.toThrow("discovery failed");
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("gives a daily check-in connected tools only while nobody else can open its bot", async () => {
    const calendar = { name: "calendar_list" };
    const discovered = async (others: Array<{ userId: string; role: string }>) => {
      const hold = {
        deps: {
          events: { append: async () => undefined },
          connector: { discoverTools: async () => [calendar] },
          prisma: {
            spaceMember: {
              findMany: async () => others.map((row) => ({ ...row, botMembers: [] })),
            },
          },
        },
        run: {
          spaceId: "space-1",
          userId: "user-1",
          trigger: "routine",
          clientNonce: "strategic-initiative:bot-1:1",
        },
        runId: "run-1",
        lease: { valid: true },
        abort: { controller: null },
      } as unknown as ConnectRunInput[1];
      const records = {
        bot: { id: "bot-1", spaceId: "space-1", userId: "user-1", access: "selected" },
        thread: { id: "thread-1" },
        storedConnections: [],
      } as unknown as ConnectRunInput[2]["records"];
      const services = { executorDeps: {} } as unknown as ConnectRunInput[0];
      return (await connectRun(services, hold, { records })).discoveredPromise;
    };
    expect(await discovered([{ userId: "user-2", role: "member" }])).toEqual([calendar]);
    expect(await discovered([{ userId: "user-2", role: "owner" }])).toEqual([]);
  });
});

describe("where a routine tracks items", () => {
  const chat = { botId: null, memberBotId: null, groupId: null, externalConversationId: null };

  it("tracks in the bot's shared chat and in a member's private chat with it", () => {
    expect(tracksRoutineItemsIn({ ...chat, botId: "bot-1" }, "bot-1")).toBe(true);
    expect(tracksRoutineItemsIn({ ...chat, memberBotId: "bot-1" }, "bot-1")).toBe(true);
  });

  it("does not track in another bot's chat, a group or an outside conversation", () => {
    expect(tracksRoutineItemsIn({ ...chat, memberBotId: "bot-2" }, "bot-1")).toBe(false);
    expect(tracksRoutineItemsIn({ ...chat, groupId: "group-1" }, "bot-1")).toBe(false);
    expect(
      tracksRoutineItemsIn(
        { ...chat, botId: "bot-1", externalConversationId: "team-chat" },
        "bot-1",
      ),
    ).toBe(false);
  });
});
