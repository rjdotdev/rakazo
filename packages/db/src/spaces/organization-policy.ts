import type { OrganizationPolicy } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import type { PrismaClient } from "../database/client.js";
import { lockOrganizationMembers, requireOrganizationManager } from "./organization-members.js";

export class ConnectorDomainNotAllowedError extends ClientError {
  constructor() {
    super(
      "FORBIDDEN",
      "Connected account domain is not allowed by your organization",
      "CONNECTOR_DOMAIN_NOT_ALLOWED",
    );
    this.name = "ConnectorDomainNotAllowedError";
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
  restrictConnectorDomains: true,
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

export async function organizationConnectorDomainPolicy(
  db: Pick<PrismaClient, "space" | "organization">,
  scope: { spaceId: string; organizationId?: string },
): Promise<{ restrictConnectorDomains: boolean; allowedDomains: string[] }> {
  if (scope.organizationId) {
    return db.organization.findUniqueOrThrow({
      where: { id: scope.organizationId },
      select: { restrictConnectorDomains: true, allowedDomains: true },
    });
  }
  const { organization } = await db.space.findUniqueOrThrow({
    where: { id: scope.spaceId },
    select: {
      organization: {
        select: { restrictConnectorDomains: true, allowedDomains: true },
      },
    },
  });
  return organization;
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
