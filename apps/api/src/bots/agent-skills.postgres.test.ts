import { randomUUID } from "node:crypto";
import { buildSkillMd } from "@rakazo/core";
import { asSystem, createDb, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { createAgentSkillsService } from "./agent-skills.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

describePostgres("renaming a skill under PostgreSQL row-level security", () => {
  it("updates the owner's routines in both spaces for an all-spaces skill", async () => {
    const db = createDb(runtimeUrl!);
    const fixtures = asSystem(db.prisma);
    const organizationId = randomUUID();
    const userId = randomUUID();
    const otherUserId = randomUUID();
    const email = `${userId}@rakazo.test`;
    try {
      await fixtures.user.createMany({
        data: [
          { id: userId, name: "Owner", email },
          { id: otherUserId, name: "Other user", email: `${otherUserId}@rakazo.test` },
        ],
      });
      await fixtures.organization.create({
        data: {
          id: organizationId,
          slug: organizationId,
          name: "Skill rename",
          createdAt: new Date(),
        },
      });
      const first = await fixtures.space.create({
        data: { id: randomUUID(), organizationId, name: "First" },
      });
      const second = await fixtures.space.create({
        data: { id: randomUUID(), organizationId, name: "Second" },
      });

      async function routine(spaceId: string, userId: string) {
        const bot = await fixtures.bot.create({
          data: { spaceId, userId, name: "Review bot", color: "gray" },
        });
        return fixtures.routine.create({
          data: {
            spaceId,
            userId,
            botId: bot.id,
            name: "Review",
            prompt: "Run @Saved review.",
            crons: [],
          },
        });
      }

      const local = await routine(first.id, userId);
      const remote = await routine(second.id, userId);
      const other = await routine(second.id, otherUserId);
      const actor = { spaceId: first.id, userId, email, isDeploymentOwner: false };
      const publishSpaceChange = vi.fn(async (_spaceId: string, _topic: string) => undefined);
      const service = createAgentSkillsService(db.prisma, { publishSpaceChange });
      const routineIds = [local.id, remote.id, other.id];

      await runAsTenant(actor, async () => {
        const visible = await db.prisma.routine.findMany({
          where: { id: { in: routineIds } },
          select: { id: true },
        });
        expect(visible).toEqual([{ id: local.id }]);

        const skill = await service.create(actor, {
          name: "Saved review",
          description: "Review steps",
          body: "Read the notes",
        });
        expect(skill.availability?.allSpaces).toBe(true);
        await service.update(actor, { skillId: skill.id, name: "Weekly review" });
        const [rename] = await service.history(actor, skill.id);
        expect(rename).toMatchObject({ canRollBack: false, canRedo: false });
        const body = (text: string) =>
          buildSkillMd({ name: "Weekly review", description: "Review steps", body: text });
        await service.update(actor, { skillId: skill.id, content: body("One") });
        await service.update(actor, { skillId: skill.id, content: body("Two") });
        const [latest, earlier] = await service.history(actor, skill.id);
        expect(earlier).toMatchObject({ canRollBack: false });
        await expect(
          service.rollBack(actor, { skillId: skill.id, editId: earlier!.id }),
        ).rejects.toMatchObject({ kind: "CONFLICT" });
        await service.rollBack(actor, { skillId: skill.id, editId: latest!.id });
        expect((await service.get(actor, { skillId: skill.id })).content).toBe(body("One"));
        expect((await service.history(actor, skill.id))[0]).toMatchObject({ canRedo: true });
        await service.redo(actor, { skillId: skill.id, editId: latest!.id });
        expect((await service.get(actor, { skillId: skill.id })).content).toBe(body("Two"));
      });

      const routines = await fixtures.routine.findMany({
        where: { id: { in: routineIds } },
        select: { id: true, prompt: true },
      });
      expect(Object.fromEntries(routines.map(({ id, prompt }) => [id, prompt]))).toEqual({
        [local.id]: "Run @Weekly review.",
        [remote.id]: "Run @Weekly review.",
        [other.id]: "Run @Saved review.",
      });
      expect(publishSpaceChange.mock.calls).toEqual(
        expect.arrayContaining([
          [first.id, "routines"],
          [second.id, "routines"],
        ]),
      );
      expect(
        publishSpaceChange.mock.calls.filter(([, topic]) => topic === "routines"),
      ).toHaveLength(2);
    } finally {
      try {
        await fixtures.organization.deleteMany({ where: { id: organizationId } });
        await fixtures.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
      } finally {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });
});
