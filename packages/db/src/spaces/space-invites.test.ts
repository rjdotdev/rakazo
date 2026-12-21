import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { setOrganizationPolicy } from "./organization-policy.js";
import {
  acceptSpaceInvite,
  createSpaceInvite,
  InviteLinksDisabledError,
  previewSpaceInvite,
} from "./space-invites.js";

const future = () => new Date(Date.now() + 60_000);
const sqlOf = (query: TemplateStringsArray | { strings: readonly string[] }) =>
  "strings" in query ? query.strings.join("?") : query.join("?");

function inviteRow(allowInviteLinks: boolean) {
  return {
    id: "invite-1",
    spaceId: "space-1",
    expiresAt: future(),
    acceptedAt: null,
    acceptedByUserId: null,
    createdBy: { name: "Ada" },
    space: {
      name: "Work",
      organizationId: "org-1",
      isDefault: false,
      deletingAt: null,
      organization: { allowedDomains: [], allowGuests: true, allowInviteLinks },
    },
  };
}

describe("allowInviteLinks organization policy", () => {
  it("updates allowInviteLinks and records an audit event", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const auditCreateMany = vi.fn(async () => ({ count: 1 }));
    const tx = {
      $queryRaw: vi.fn(async () => [{ lock: "ok" }]),
      member: { findFirst: vi.fn(async () => ({ role: "admin" })) },
      user: { findUnique: vi.fn(async () => ({ email: "admin@example.test" })) },
      organization: { updateMany },
      auditEvent: { createMany: auditCreateMany },
    };
    const prisma = {
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    await expect(
      setOrganizationPolicy(prisma, {
        userId: "user-admin",
        organizationId: "org-1",
        key: "allowInviteLinks",
        allowed: false,
      }),
    ).resolves.toBe(true);

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "org-1", allowInviteLinks: true },
      data: { allowInviteLinks: false },
    });
    expect(auditCreateMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          action: "organization.policy.changed",
          organizationId: "org-1",
          metadata: { key: "allowInviteLinks", allowed: false },
        }),
      ],
    });
  });

  it("refuses creating a space invite link when disabled under a FOR SHARE lock", async () => {
    const inviteCreate = vi.fn();
    const queryRaw = vi.fn(async (query: TemplateStringsArray | { strings: readonly string[] }) => {
      if (sqlOf(query).includes('FROM "organization"')) return [{ allowInviteLinks: false }];
      return [{ lock: "ok" }];
    });
    const tx = {
      $queryRaw: queryRaw,
      spaceMember: {
        findUnique: vi.fn(async () => ({ role: "owner", member: { role: "owner" } })),
      },
      space: {
        findUnique: vi.fn(async () => ({
          deletingAt: null,
          name: "Work",
          organizationId: "org-1",
        })),
      },
      spaceInvite: { count: vi.fn(async () => 0), create: inviteCreate },
      securityEvent: { count: vi.fn(async () => 0) },
    };
    const prisma = {
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    await expect(
      createSpaceInvite(prisma, { spaceId: "space-1", userId: "user-owner" }),
    ).rejects.toThrow(InviteLinksDisabledError);
    await expect(
      createSpaceInvite(prisma, {
        spaceId: "space-1",
        userId: "user-owner",
        email: { address: "bob@example.test", sendsEmail: true, recipientKey: (e) => e },
      }),
    ).rejects.toThrow(InviteLinksDisabledError);
    expect(
      queryRaw.mock.calls.some(([query]) => {
        const sql = sqlOf(query);
        return sql.includes('FROM "organization"') && sql.includes("FOR SHARE");
      }),
    ).toBe(true);
    expect(inviteCreate).not.toHaveBeenCalled();
  });

  it("refuses previewing and accepting an invite link when disabled for non-members", async () => {
    const inviteUpdateMany = vi.fn();
    const lockKeys: string[] = [];
    const queries: string[] = [];
    const queryRaw = vi.fn(
      async (
        query: TemplateStringsArray | { strings: readonly string[]; values?: readonly unknown[] },
      ) => {
        queries.push(sqlOf(query));
        if ("strings" in query && query.values) {
          for (const value of query.values) {
            if (typeof value === "string") lockKeys.push(value);
          }
        }
        return [{ allowedDomains: [], allowGuests: true, allowInviteLinks: false }];
      },
    );
    const tx = {
      $queryRaw: queryRaw,
      spaceInvite: {
        findUnique: vi.fn(async () => inviteRow(false)),
        updateMany: inviteUpdateMany,
      },
      spaceMember: {
        findUnique: vi.fn(async () => null),
        count: vi.fn(async () => 0),
      },
      member: { findFirst: vi.fn(async () => ({ id: "member-1" })) },
    };
    const prisma = {
      ...tx,
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    await expect(
      previewSpaceInvite(prisma, { token: "tok", userId: "user-2", requireVerifiedEmail: false }),
    ).rejects.toThrow(InviteLinksDisabledError);
    await expect(
      acceptSpaceInvite(prisma, { token: "tok", userId: "user-2", requireVerifiedEmail: false }),
    ).rejects.toThrow(InviteLinksDisabledError);
    expect(lockKeys).not.toContain("organization-members:org-1");
    expect(
      queries.some((sql) => sql.includes('FROM "organization"') && sql.includes("FOR SHARE")),
    ).toBe(true);
    expect(inviteUpdateMany).not.toHaveBeenCalled();
  });

  it("lets an existing space member reopen their link even when invite links are disabled", async () => {
    const tx = {
      spaceInvite: { findUnique: vi.fn(async () => inviteRow(false)) },
      spaceMember: { findUnique: vi.fn(async () => ({ id: "sm-1" })) },
    };
    const prisma = {
      ...tx,
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaClient;

    await expect(
      previewSpaceInvite(prisma, { token: "tok", userId: "user-1", requireVerifiedEmail: false }),
    ).resolves.toMatchObject({ alreadyMember: true });
    await expect(
      acceptSpaceInvite(prisma, { token: "tok", userId: "user-1", requireVerifiedEmail: false }),
    ).resolves.toEqual({ spaceId: "space-1", organizationId: "org-1", joined: false });
  });
});
