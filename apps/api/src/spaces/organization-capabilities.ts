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

function signalOrganization(label: string, source: string, send: () => Promise<void>) {
  void bestEffort(
    label,
    retryWhileDatabaseUnavailable(() => runAsSystem(label, send), { source, waitMs: 15_000 }),
  );
}

export async function signalOrganizationCapabilities(
  prisma: PrismaClient,
  events: Pick<ThreadEvents, "publishSpaceChange"> | undefined,
  organizationId: string | null | undefined,
) {
  if (!organizationId || !events?.publishSpaceChange) return;
  const publish = events.publishSpaceChange.bind(events);
  signalOrganization(
    "publish organization capability changes",
    "organization capability signal",
    async () => {
      const spaces = await prisma.space.findMany({
        where: { organizationId, deletingAt: null },
        select: { id: true },
      });
      await Promise.all(spaces.map(({ id }) => publish(id, "capabilities")));
    },
  );
}

export async function signalOrganizationPhoneCalls(
  prisma: PrismaClient,
  events: Pick<ThreadEvents, "notifyIncomingCalls"> | undefined,
  organizationId: string | null | undefined,
) {
  if (!organizationId || !events?.notifyIncomingCalls) return;
  const notify = events.notifyIncomingCalls.bind(events);
  signalOrganization(
    "publish organization phone call changes",
    "organization phone call signal",
    async () => {
      const members = await prisma.spaceMember.findMany({
        where: { space: { organizationId, deletingAt: null } },
        select: { userId: true },
        distinct: ["userId"],
      });
      await Promise.all(members.map(({ userId }) => notify(userId)));
    },
  );
}
