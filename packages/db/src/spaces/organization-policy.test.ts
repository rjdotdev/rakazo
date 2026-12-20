import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import {
  isConnectorDomainRestricted,
  lockAndReadConnectorDomainPolicy,
  organizationConnectorDomainPolicy,
  setOrganizationPolicy,
} from "./organization-policy.js";

describe("organizationConnectorDomainPolicy", () => {
  it("reads domain restriction from the organization directly for shared connections", async () => {
    const db = {
      organization: {
        findUniqueOrThrow: vi.fn(async () => ({
          restrictConnectorDomains: true,
          allowedDomains: ["acme.test"],
        })),
      },
      space: { findUniqueOrThrow: vi.fn() },
    };
    await expect(
      organizationConnectorDomainPolicy(db as never, {
        spaceId: "space-1",
        organizationId: "org-1",
      }),
    ).resolves.toEqual({ restrictConnectorDomains: true, allowedDomains: ["acme.test"] });
    expect(db.organization.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: "org-1" },
      select: { restrictConnectorDomains: true, allowedDomains: true },
    });
    expect(db.space.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("reads domain restriction through the space for personal connections", async () => {
    const db = {
      organization: { findUniqueOrThrow: vi.fn() },
      space: {
        findUniqueOrThrow: vi.fn(async () => ({
          organization: { restrictConnectorDomains: false, allowedDomains: [] },
        })),
      },
    };
    await expect(
      organizationConnectorDomainPolicy(db as never, { spaceId: "space-1" }),
    ).resolves.toEqual({ restrictConnectorDomains: false, allowedDomains: [] });
    expect(db.space.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: "space-1" },
      select: {
        organization: { select: { restrictConnectorDomains: true, allowedDomains: true } },
      },
    });
    expect(db.organization.findUniqueOrThrow).not.toHaveBeenCalled();
  });
});

describe("lockAndReadConnectorDomainPolicy", () => {
  it("acquires the organization members lock before reading domain policy for a space", async () => {
    const calls: string[] = [];
    const tx = {
      space: {
        findUniqueOrThrow: vi.fn(async () => {
          calls.push("space");
          return { organizationId: "org-1" };
        }),
      },
      $queryRaw: vi.fn(async () => {
        calls.push("lock");
        return [];
      }),
      organization: {
        findUniqueOrThrow: vi.fn(async () => {
          calls.push("organization");
          return { restrictConnectorDomains: true, allowedDomains: ["acme.test"] };
        }),
      },
    };
    const policy = await lockAndReadConnectorDomainPolicy(tx as never, { spaceId: "space-1" });
    expect(policy).toEqual({ restrictConnectorDomains: true, allowedDomains: ["acme.test"] });
    expect(isConnectorDomainRestricted(policy)).toBe(true);
    expect(calls).toEqual(["space", "lock", "organization"]);
  });
});

describe("setOrganizationPolicy restrictConnectorDomains", () => {
  it("updates the flag and records an audit event when changed", async () => {
    const tx = {
      $queryRaw: vi.fn(async () => []),
      member: { findFirst: vi.fn(async () => ({ role: "owner" })) },
      user: { findUnique: vi.fn(async () => ({ email: "owner@acme.test" })) },
      organization: { updateMany: vi.fn(async () => ({ count: 1 })) },
      auditEvent: { createMany: vi.fn(async () => ({ count: 1 })) },
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<boolean>) => fn(tx)),
    } as unknown as PrismaClient;

    await expect(
      setOrganizationPolicy(prisma, {
        userId: "user-owner",
        organizationId: "org-1",
        key: "restrictConnectorDomains",
        allowed: true,
      }),
    ).resolves.toBe(true);
    expect(tx.organization.updateMany).toHaveBeenCalledWith({
      where: { id: "org-1", restrictConnectorDomains: false },
      data: { restrictConnectorDomains: true },
    });
    expect(tx.auditEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          action: "organization.policy.changed",
          organizationId: "org-1",
          metadata: { key: "restrictConnectorDomains", allowed: true },
        }),
      ],
    });
  });
});
