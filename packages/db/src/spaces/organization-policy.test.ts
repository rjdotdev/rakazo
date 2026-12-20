import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { organizationPolicySelect, setOrganizationPolicy } from "./organization-policy.js";

describe("organizationPolicy allowPhoneCalls", () => {
  it("selects allowPhoneCalls and updates it with an audit event", async () => {
    expect(organizationPolicySelect.allowPhoneCalls).toBe(true);
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const auditCreateMany = vi.fn(async () => ({ count: 1 }));
    const tx = {
      $queryRaw: vi.fn(async () => []),
      member: { findFirst: vi.fn(async () => ({ role: "admin" })) },
      user: { findUnique: vi.fn(async () => null) },
      organization: { findUnique: vi.fn(async () => ({ name: "Acme" })), updateMany },
      auditEvent: { createMany: auditCreateMany },
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    } as unknown as PrismaClient;

    const changed = await setOrganizationPolicy(prisma, {
      userId: "user-1",
      organizationId: "org-1",
      key: "allowPhoneCalls",
      allowed: false,
    });

    expect(changed).toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "org-1", allowPhoneCalls: true },
      data: { allowPhoneCalls: false },
    });
    expect(auditCreateMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          action: "organization.policy.changed",
          organizationId: "org-1",
          metadata: { key: "allowPhoneCalls", allowed: false },
        }),
      ],
    });
  });
});
