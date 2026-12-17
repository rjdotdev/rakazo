import type { SpaceChangeKind } from "@rakazo/contracts";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { retryWhileDatabaseUnavailable, runAsSystem } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";

export function signalSpaceCapabilities(
  events: Pick<ThreadEvents, "publishSpaceChange"> | undefined,
  spaceId: string,
  kind: SpaceChangeKind = "capabilities",
) {
  if (!events?.publishSpaceChange) return;
  void bestEffort("publish capability change", events.publishSpaceChange(spaceId, kind));
}

export function signalCapabilitiesChange(
  prisma: PrismaClient,
  events: Pick<ThreadEvents, "publishSpaceChange"> | undefined,
  spaceId: string,
  organizationId?: string | null,
  kind: SpaceChangeKind = "capabilities",
) {
  if (organizationId) void signalOrganizationCapabilities(prisma, events, organizationId, kind);
  else signalSpaceCapabilities(events, spaceId, kind);
}

export async function signalOrganizationCapabilities(
  prisma: PrismaClient,
  events: Pick<ThreadEvents, "publishSpaceChange"> | undefined,
  organizationId: string | null | undefined,
  kind: SpaceChangeKind = "capabilities",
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
        await Promise.all(spaces.map(({ id }) => publish(id, kind)));
      },
      { source: "organization capability signal", waitMs: 15_000 },
    ),
  );
}
