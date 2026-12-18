import { describe, expect, it, vi } from "vitest";
import { IsolationError } from "../database/scope.js";
import { getBotAnalytics, setBotMinutesSaved } from "./bot-analytics.js";

const actor = { spaceId: "space-1", userId: "member" };

function prisma(
  options: { role?: string; botOwner?: string; found?: boolean; updated?: number } = {},
) {
  const groupBy = vi
    .fn()
    .mockResolvedValueOnce([
      { authorUserId: "a", _count: { _all: 4 } },
      { authorUserId: "b", _count: { _all: 2 } },
    ])
    .mockResolvedValueOnce([{ authorUserId: "b" }]);
  return {
    spaceMember: { findUnique: vi.fn(async () => ({ role: options.role ?? "member" })) },
    bot: {
      findFirst: vi.fn(async () =>
        options.found === false
          ? null
          : { id: "bot-1", userId: options.botOwner ?? "member", minutesSavedPerRequest: 12 },
      ),
      updateMany: vi.fn(async () => ({ count: options.updated ?? 1 })),
    },
    message: { groupBy },
    run: {
      count: vi.fn(async (..._args: [{ where: { completedAt: unknown; OR: unknown } }]) => 9),
    },
  };
}

describe("bot analytics", () => {
  it("counts people and messages without reading message content", async () => {
    const db = prisma();
    const now = new Date("2026-12-17T00:00:00.000Z");
    const result = await getBotAnalytics(db as never, actor, { botId: "bot-1", days: 7 }, now);
    expect(result).toEqual({
      days: 7,
      activeUsers: 2,
      newUsers: 1,
      messages: 6,
      completedRequests: 9,
      minutesPerRequest: 12,
    });
    const [windowed, first] = db.message.groupBy.mock.calls.map(([args]) => args);
    expect(windowed.where.createdAt.gte).toEqual(new Date("2026-12-10T00:00:00.000Z"));
    expect(first.having).toEqual({
      createdAt: { _min: { gte: new Date("2026-12-10T00:00:00.000Z") } },
    });
    expect(db.run.count.mock.calls[0]?.[0].where.completedAt).toEqual({
      gte: windowed.where.createdAt.gte,
    });
    expect(db.run.count.mock.calls[0]?.[0].where.OR).toEqual([
      { groupReplyOptional: false },
      { firstResponseAt: { not: null } },
    ]);
    expect(JSON.stringify(db.message.groupBy.mock.calls)).not.toContain("blocks");
  });

  it("refuses a member who does not own the bot", async () => {
    const db = prisma({ botOwner: "someone-else" });
    await expect(getBotAnalytics(db as never, actor, { botId: "bot-1", days: 30 })).rejects.toThrow(
      /Only this bot's owner/,
    );
    await expect(
      setBotMinutesSaved(db as never, actor, { botId: "bot-1", minutes: 5 }),
    ).rejects.toThrow(/Only this bot's owner/);
    expect(db.bot.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a Space owner who does not own the bot, and hides a bot they cannot see", async () => {
    const db = prisma({ role: "owner", botOwner: "someone-else" });
    await expect(getBotAnalytics(db as never, actor, { botId: "bot-1", days: 30 })).rejects.toThrow(
      /Only this bot's owner/,
    );
    await expect(
      setBotMinutesSaved(db as never, actor, { botId: "bot-1", minutes: null }),
    ).rejects.toThrow(/Only this bot's owner/);
    expect(db.bot.updateMany).not.toHaveBeenCalled();
    const owned = prisma({ role: "owner" });
    await setBotMinutesSaved(owned as never, actor, { botId: "bot-1", minutes: null });
    expect(owned.bot.updateMany).toHaveBeenCalledWith({
      where: { id: "bot-1", spaceId: "space-1", userId: "member" },
      data: { minutesSavedPerRequest: null },
    });
    await expect(
      getBotAnalytics(prisma({ found: false }) as never, actor, { botId: "x", days: 7 }),
    ).rejects.toBeInstanceOf(IsolationError);
  });

  it("rejects a save that no longer matches the bot's owner", async () => {
    await expect(
      setBotMinutesSaved(prisma({ updated: 0 }) as never, actor, { botId: "bot-1", minutes: 5 }),
    ).rejects.toThrow(/Only this bot's owner/);
  });
});
