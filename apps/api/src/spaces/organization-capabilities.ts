import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { retryWhileDatabaseUnavailable, runAsSystem } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";

export function signalSpaceCapabilities(
  events: Pick<ThreadEvents, "publishSpaceChange"> | undefined,
  spaceId: string,
) {
  if (!events?.publishSpaceChange) return;
  void bestEffort("publish capability change", events.publishSpaceChange(spaceId, "capabilities"));
}

export function signalCapabilitiesChange(
  prisma: PrismaClient,
  events: Pick<ThreadEvents, "publishSpaceChange"> | undefined,
  spaceId: string,
  organizationId?: string | null,
) {
  if (organizationId) void signalOrganizationCapabilities(prisma, events, organizationId);
  else signalSpaceCapabilities(events, spaceId);
}

export async function signalOrganizationCapabilities(
  prisma: PrismaClient,
  events: Pick<ThreadEvents, "publishSpaceChange"> | undefined,
  organizationId: string | null | undefined,
) {
  if (!organizationId || !events?.publishSpaceChange) return;
  const publish = events.publishSpaceChange.bind(events);
  void bestEffort(
    "publish organization capability changes",
    retryWhileDatabaseUnavailable(
      async () => {
        const spaces = await runAsSystem("notify Spaces whose shared capabilities changed", () =>
          prisma.space.findMany({
            where: { organizationId, deletingAt: null },
            select: { id: true },
          }),
        );
        await Promise.all(spaces.map(({ id }) => publish(id, "capabilities")));
      },
      { source: "organization capability signal", waitMs: 15_000 },
    ),
  );
}

export async function signalOrganizationPhoneCalls(
  prisma: PrismaClient,
  events: Pick<ThreadEvents, "notifyIncomingCalls"> | undefined,
  organizationId: string | null | undefined,
) {
  if (!organizationId || !events?.notifyIncomingCalls) return;
  const notify = events.notifyIncomingCalls.bind(events);
  void bestEffort(
    "publish organization phone call changes",
    retryWhileDatabaseUnavailable(
      async () => {
        const members = await runAsSystem(
          "notify users whose organization phone call policy changed",
          () =>
            prisma.spaceMember.findMany({
              where: { space: { organizationId, deletingAt: null } },
              select: { userId: true },
              distinct: ["userId"],
            }),
        );
        await Promise.all(members.map(({ userId }) => notify(userId)));
      },
      { source: "organization phone call signal", waitMs: 15_000 },
    ),
  );
}
