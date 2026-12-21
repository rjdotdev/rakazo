import type { OrganizationPolicy } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { lockOrganizationMembers, requireOrganizationManager } from "./organization-members.js";

export class PhoneCallsDisabledError extends ClientError {
  constructor() {
    super("FORBIDDEN", "Phone calls are turned off by your organization admin.");
  }
}

export const organizationPolicySelect = {
  allowGuests: true,
  allowPersonalMcp: true,
  allowCustomApis: true,
  allowPersonalPlugins: true,
  allowPersonalModels: true,
  allowNeverAsk: true,
  allowPermanentApprovals: true,
  allowPhoneCalls: true,
} as const satisfies Record<keyof OrganizationPolicy, true>;

export async function organizationPolicyForSpace(
  db: Pick<PrismaClient, "space">,
  spaceId: string,
): Promise<OrganizationPolicy> {
  const { organization } = await db.space.findUniqueOrThrow({
    where: { id: spaceId },
    select: { organization: { select: organizationPolicySelect } },
  });
  return organization;
}

export async function readOrganizationAllowsPhoneCallsLocked(
  tx: Prisma.TransactionClient,
  spaceId: string,
): Promise<boolean> {
  const space = await tx.space.findUniqueOrThrow({
    where: { id: spaceId },
    select: { organizationId: true },
  });
  await lockOrganizationMembers(tx, space.organizationId);
  const { allowPhoneCalls } = await tx.organization.findUniqueOrThrow({
    where: { id: space.organizationId },
    select: { allowPhoneCalls: true },
  });
  return allowPhoneCalls;
}

export async function assertOrganizationAllowsPhoneCallsLocked(
  tx: Prisma.TransactionClient,
  spaceId: string,
): Promise<void> {
  if (!(await readOrganizationAllowsPhoneCallsLocked(tx, spaceId))) {
    throw new PhoneCallsDisabledError();
  }
}

export async function setOrganizationPolicy(
  prisma: PrismaClient,
  input: {
    userId: string;
    organizationId: string;
    key: keyof OrganizationPolicy;
    allowed: boolean;
  },
) {
  const { organizationId, userId, key, allowed } = input;
  return prisma.$transaction(async (tx) => {
    await lockOrganizationMembers(tx, organizationId);
    await requireOrganizationManager(tx, organizationId, userId);
    const changed = await tx.organization.updateMany({
      where: { id: organizationId, [key]: !allowed },
      data: { [key]: allowed },
    });
    if (!changed.count) return false;
    await recordAuditEventInTransaction(tx, {
      action: "organization.policy.changed",
      actor: { type: "user", id: userId },
      organizationId,
      target: { type: "organization", id: organizationId },
      metadata: { key, allowed },
    });
    return true;
  });
}
