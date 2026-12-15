import { readFileSync } from "node:fs";
import { createRouterClient } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

/** [0] a CA, [1] a server certificate it signed. */
const [CA, SERVER] = [
  ...readFileSync(
    new URL(
      "../../../../packages/adapters/src/computers/trusted-ca-test-certificates.pem",
      import.meta.url,
    ),
    "utf8",
  ).matchAll(/-----BEGIN [A-Z ]+-----[^-]+-----END [A-Z ]+-----/g),
].map(([block]) => block);
if (!CA || !SERVER) throw new Error("test certificates missing");

type Row = {
  id: string;
  userId: string;
  name: string;
  fingerprint: string;
  pem: string;
  expiresAt: Date;
  createdAt: Date;
};

/** The trusted_ca_certificates table, with its unique (userId, fingerprint). */
function fakeTable() {
  const rows: Row[] = [];

  const matches = (row: Row, where: Partial<Row>) =>
    Object.entries(where).every(([key, value]) => row[key as keyof Row] === value);
  return {
    rows,
    trustedCaCertificate: {
      findMany: async ({ where }: { where: Partial<Row> }) =>
        rows.filter((row) => matches(row, where)),
      findUnique: async ({
        where,
      }: {
        where: { userId_fingerprint: { userId: string; fingerprint: string } };
      }) => rows.find((row) => matches(row, where.userId_fingerprint)) ?? null,
      count: async ({ where }: { where: Partial<Row> }) =>
        rows.filter((row) => matches(row, where)).length,
      create: async ({ data }: { data: Omit<Row, "id" | "createdAt"> }) => {
        const row = { ...data, id: `ca${rows.length + 1}`, createdAt: new Date() };
        rows.push(row);
        return row;
      },
      deleteMany: async ({ where }: { where: Partial<Row> }) => {
        const before = rows.length;
        for (let index = rows.length - 1; index >= 0; index -= 1) {
          if (matches(rows[index]!, where)) rows.splice(index, 1);
        }
        return { count: before - rows.length };
      },
    },
  };
}

function setup() {
  const table = fakeTable();
  const deps = {
    prisma: {
      trustedCaCertificate: table.trustedCaCertificate,
      space: { findUnique: async () => null },
    } as unknown as PrismaClient,
    env: {
      defaultProvider: "fake",
      defaultModel: "fake-model",
      webOrigin: "http://127.0.0.1:5173",
      screenProxySecret: "fake-test-secret",
      sandboxProvider: "fake",
    },
    dataDir: "/tmp/rakazo-router-test",
  } as unknown as RouterDeps;
  const client = (userId: string) =>
    createRouterClient(createRouter(deps), {
      context: {
        actor: {
          userId,
          spaceId: "space-1",
          email: `${userId}@rakazo.test`,
          isDeploymentOwner: false,
        } satisfies Actor,
      } as never,
    }).trustedCaCertificates;
  return { rows: table.rows, client };
}

describe("trusted CA certificates", () => {
  it("keeps each person's CAs to themselves, once each", async () => {
    const { rows, client } = setup();
    const alice = client("user-a");
    const added = await alice.add({ certificate: CA });
    expect(added).toMatchObject({
      name: "Example Corp Proxy CA",
      fingerprint: expect.stringMatching(/^B9:F0:8A(:[0-9A-F]{2}){29}$/),
    });
    expect(await alice.add({ certificate: `\n${CA}\n` })).toEqual(added);
    expect(rows).toHaveLength(1);
    expect(await client("user-b").list()).toEqual([]);
    await client("user-b").remove({ id: added.id });
    expect(await alice.list()).toEqual([added]);
    await alice.remove({ id: added.id });
    expect(await alice.list()).toEqual([]);
  });

  it("says why a certificate can't be added", async () => {
    const { rows, client } = setup();
    await expect(client("user-a").add({ certificate: SERVER })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/isn't a certificate authority/),
    });
    for (let index = 0; index < 20; index += 1) {
      rows.push({
        id: `x${index}`,
        userId: "user-a",
        name: "Other CA",
        fingerprint: `f${index}`,
        pem: "pem",
        expiresAt: new Date("2100-01-01T00:00:00.000Z"),
        createdAt: new Date(),
      });
    }
    await expect(client("user-a").add({ certificate: CA })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "You can add up to 20 certificates. Remove one first.",
    });
  });
});
