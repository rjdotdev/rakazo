import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  AdapterContext,
  ComputerRef,
  ProcessEvent,
  SandboxProvider,
} from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import type { RunContext } from "../runs/assembly/run-context.js";
import {
  formatCaFingerprint,
  installTrustedCaCertificates,
  parseTrustedCaCertificate,
  syncComputerTrustedCas,
  TRUSTED_CA_SYNC_SCRIPT,
  TrustedCaCertificateError,
  trustedCaShellEnvironment,
} from "./trusted-ca-certificates.js";
import { trustedCaEnvironment } from "./trusted-ca-shell.js";

const run = promisify(execFile);
const context = { signal: new AbortController().signal } as AdapterContext;
const NOW = new Date("2027-01-01T00:00:00.000Z");

/** [0] Example Corp CA, [1] localhost server it signed, [2] that server's key, [3] RSA-1024 CA, [4] EC CA. */
const FIXTURE = [
  ...readFileSync(new URL("./trusted-ca-test-certificates.pem", import.meta.url), "utf8").matchAll(
    /-----BEGIN [A-Z ]+-----[^-]+-----END [A-Z ]+-----/g,
  ),
].map(([block]) => block);
const CA = FIXTURE[0]!;
const CA_FINGERPRINT = "b9f08aa246e32d7e2b22429681913a0b08aa509f7ca4002236756b58dc4a49c1";

function reason(text: string, now = NOW): string {
  try {
    parseTrustedCaCertificate(text, now);
  } catch (error) {
    expect(error).toBeInstanceOf(TrustedCaCertificateError);
    return (error as Error).message;
  }
  throw new Error("accepted");
}

describe("parseTrustedCaCertificate", () => {
  it("accepts one CA as PEM or base64 DER and names it", () => {
    const parsed = parseTrustedCaCertificate(`\n${CA}\n`, NOW);
    expect(parsed).toMatchObject({ name: "Example Corp Proxy CA", fingerprint: CA_FINGERPRINT });
    expect(parsed.pem.trim()).toBe(CA.trim());
    expect(parsed.expiresAt.getUTCFullYear()).toBe(2126);
    const base64 = CA.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
    expect(parseTrustedCaCertificate(base64, NOW).fingerprint).toBe(CA_FINGERPRINT);
    expect(parseTrustedCaCertificate(FIXTURE[4]!, NOW).name).toBe("Only Org");
    expect(formatCaFingerprint(CA_FINGERPRINT)).toMatch(/^B9:F0:8A(:[0-9A-F]{2}){29}$/);
  });

  it("refuses anything that isn't one valid, strong CA", () => {
    expect(reason(`${CA}\n${FIXTURE[2]}`)).toMatch(/private key/);
    expect(reason(`${CA}\n${CA}`)).toBe("Add one certificate at a time.");
    expect(reason(FIXTURE[1]!)).toMatch(/isn't a certificate authority/);
    expect(reason(FIXTURE[3]!)).toMatch(/too weak/);
    expect(reason(CA, new Date("2200-01-01T00:00:00.000Z"))).toMatch(/expired/);
    expect(reason(CA, new Date("2020-01-01T00:00:00.000Z"))).toMatch(/isn't valid yet/);
    expect(reason("hello")).toMatch(/PEM or DER/);
    // Base64 with junk Node would quietly skip is not a certificate.
    expect(reason(`${CA.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")}!!`)).toMatch(
      /PEM or DER/,
    );
  });
});

/** Runs the script the way a computer would, with HOME in a temporary folder. */
async function runScript(home: string, fingerprints: string[], pems: string[]) {
  const { stdout } = await run("sh", ["-c", TRUSTED_CA_SYNC_SCRIPT], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      RAKAZO_TRUSTED_CA_FINGERPRINTS: fingerprints.join(" "),
      RAKAZO_TRUSTED_CA_PEMS: pems.join("\n"),
    },
  });
  return stdout.trim();
}

async function hasCertutil() {
  try {
    await run("sh", ["-c", "command -v certutil"]);
    return true;
  } catch {
    return false;
  }
}

async function nssNicknames(home: string) {
  const { stdout } = await run("certutil", ["-L", "-d", `sql:${home}/.pki/nssdb`]);
  return stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[0])
    .filter((nick) => nick?.startsWith("rakazo-trusted-ca-"));
}

describe("TRUSTED_CA_SYNC_SCRIPT", () => {
  it("trusts exactly the listed CAs and removes them all when the list empties", async () => {
    const home = await mkdtemp(join(tmpdir(), "trusted-ca-"));
    const ec = parseTrustedCaCertificate(FIXTURE[4]!, NOW);
    try {
      const folder = await runScript(home, [CA_FINGERPRINT, ec.fingerprint], [CA, ec.pem]);
      expect(folder).toBe(join(home, ".local/share/rakazo/trusted-ca"));
      const extra = await readFile(join(folder, "extra.pem"), "utf8");
      expect(extra.match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
      const bundle = await readFile(join(folder, "bundle.pem"), "utf8");
      expect(bundle.endsWith(extra)).toBe(true);
      expect((await stat(join(folder, "extra.pem"))).mode & 0o077).toBe(0);
      const nss = await hasCertutil();
      if (nss) {
        expect((await nssNicknames(home)).sort()).toEqual(
          [`rakazo-trusted-ca-${CA_FINGERPRINT}`, `rakazo-trusted-ca-${ec.fingerprint}`].sort(),
        );
        const { stdout } = await run("certutil", [
          "-L",
          "-d",
          `sql:${home}/.pki/nssdb`,
          "-n",
          `rakazo-trusted-ca-${CA_FINGERPRINT}`,
        ]);
        // Trusted for TLS servers, and for nothing else.
        expect(stdout).toMatch(
          /SSL Flags:\s+Valid CA\s+Trusted CA\s+Email Flags:\s+Object Signing Flags:\s*$/,
        );
      }

      await runScript(home, [ec.fingerprint], [ec.pem]);
      expect((await readFile(join(folder, "extra.pem"), "utf8")).trim()).toBe(ec.pem.trim());
      if (nss) expect(await nssNicknames(home)).toEqual([`rakazo-trusted-ca-${ec.fingerprint}`]);

      // Two runs of a shared computer setting it up at once both finish with the same result.
      await Promise.all([
        runScript(home, [CA_FINGERPRINT, ec.fingerprint], [CA, ec.pem]),
        runScript(home, [CA_FINGERPRINT, ec.fingerprint], [CA, ec.pem]),
      ]);
      expect(
        (await readFile(join(folder, "extra.pem"), "utf8")).match(/BEGIN CERTIFICATE/g),
      ).toHaveLength(2);
      if (nss) expect(await nssNicknames(home)).toHaveLength(2);

      expect(await runScript(home, [], [])).toBe("");
      await expect(stat(folder)).rejects.toThrow();
      if (nss) expect(await nssNicknames(home)).toEqual([]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

function sandbox(exitCode = 0) {
  const requests: { argv: string[]; env?: Record<string, string> }[] = [];
  const provider = {
    async *execute(
      _computer: ComputerRef,
      request: { argv: string[]; env?: Record<string, string> },
    ): AsyncGenerator<ProcessEvent> {
      requests.push(request);
      yield { type: "stdout", data: "/home/rakazo/.local/share/rakazo/trusted-ca\n" };
      yield { type: "exit", code: exitCode };
    },
  } as unknown as SandboxProvider;
  return { requests, provider };
}

function prisma(rows: { fingerprint: string; pem: string }[]) {
  const updates: unknown[] = [];
  const reads: unknown[] = [];
  const client = {
    trustedCaCertificate: {
      findMany: async (query: unknown) => {
        reads.push(query);
        return rows;
      },
    },
    computer: {
      updateMany: async (query: unknown) => {
        updates.push(query);
        return { count: 1 };
      },
    },
  } as unknown as PrismaClient;
  return { client, updates, reads };
}

const ref = { id: "provider-ref", botId: "bot", providerRef: "p", kind: "docker" } as ComputerRef;

describe("syncComputerTrustedCas", () => {
  it("installs the owner's CAs and marks the computer", async () => {
    const box = sandbox();
    const db = prisma([{ fingerprint: CA_FINGERPRINT, pem: CA }]);
    await syncComputerTrustedCas(
      { prisma: db.client, sandbox: box.provider },
      { id: "computer", userId: "owner", trustedCaSyncedAt: null },
      ref,
      context,
    );
    expect(db.reads[0]).toMatchObject({
      where: { userId: "owner", expiresAt: { gt: expect.any(Date) } },
    });
    expect(box.requests[0]?.env).toEqual({
      RAKAZO_TRUSTED_CA_FINGERPRINTS: CA_FINGERPRINT,
      RAKAZO_TRUSTED_CA_PEMS: CA.trim(),
    });
    expect(db.updates).toEqual([
      { where: { id: "computer" }, data: { trustedCaSyncedAt: expect.any(Date) } },
    ]);
  });

  it("leaves a computer that never had CAs alone, and cleans one that had some", async () => {
    const untouched = sandbox();
    const none = prisma([]);
    await syncComputerTrustedCas(
      { prisma: none.client, sandbox: untouched.provider },
      { id: "computer", userId: "owner", trustedCaSyncedAt: null },
      ref,
      context,
    );
    expect(untouched.requests).toEqual([]);

    // Once marked, a computer is reconciled at every start, so CAs a failed install or a
    // restored home left behind come off too.
    const cleaned = sandbox();
    for (let start = 0; start < 2; start += 1) {
      await syncComputerTrustedCas(
        { prisma: none.client, sandbox: cleaned.provider },
        { id: "computer", userId: "owner", trustedCaSyncedAt: new Date("2026-01-01") },
        ref,
        context,
      );
    }
    expect(cleaned.requests.map((request) => request.env?.RAKAZO_TRUSTED_CA_FINGERPRINTS)).toEqual([
      "",
      "",
    ]);
    expect(none.updates).toEqual([]);
  });

  it("marks the computer before installing, so a failed install is still cleaned later", async () => {
    const db = prisma([{ fingerprint: CA_FINGERPRINT, pem: CA }]);
    await expect(
      syncComputerTrustedCas(
        { prisma: db.client, sandbox: sandbox(1).provider },
        { id: "computer", userId: "owner", trustedCaSyncedAt: null },
        ref,
        context,
      ),
    ).rejects.toThrow(/exited with 1/);
    expect(db.updates).toEqual([
      { where: { id: "computer" }, data: { trustedCaSyncedAt: expect.any(Date) } },
    ]);
    const shell = prisma([{ fingerprint: CA_FINGERPRINT, pem: CA }]);
    await trustedCaEnvironment(
      { deps: { prisma: shell.client, sandbox: sandbox(1).provider }, context, state: {} } as never,
      ref,
      { id: "computer", userId: "owner" },
      {},
    );
    expect(shell.updates).toHaveLength(1);
  });

  it("skips the user's own machine and fails loudly when setup fails", async () => {
    const box = sandbox();
    const db = prisma([{ fingerprint: CA_FINGERPRINT, pem: CA }]);
    await syncComputerTrustedCas(
      { prisma: db.client, sandbox: box.provider },
      { id: "computer", userId: "owner", trustedCaSyncedAt: null },
      { ...ref, kind: "desktop" },
      context,
    );
    expect(box.requests).toEqual([]);
    await expect(
      installTrustedCaCertificates(
        sandbox(1).provider,
        ref,
        [{ fingerprint: "a", pem: CA }],
        context,
      ),
    ).rejects.toThrow(/exited with 1/);
    expect(trustedCaShellEnvironment("/t")).toMatchObject({
      NODE_EXTRA_CA_CERTS: "/t/extra.pem",
      SSL_CERT_FILE: "/t/bundle.pem",
    });
  });
});

describe("trustedCaEnvironment", () => {
  function run(box: ReturnType<typeof sandbox>, db: ReturnType<typeof prisma>) {
    return {
      deps: { prisma: db.client, sandbox: box.provider },
      context,
      state: {},
    } as unknown as RunContext;
  }

  it("points a command at the owner's CAs once per attempt and marks the computer", async () => {
    const box = sandbox();
    const db = prisma([{ fingerprint: CA_FINGERPRINT, pem: CA }]);
    const ctx = run(box, db);
    const stored = { id: "computer", userId: "owner" };
    const env = await trustedCaEnvironment(ctx, ref, stored, { KEEP: "1" });
    expect(env).toMatchObject({
      KEEP: "1",
      SSL_CERT_FILE: "/home/rakazo/.local/share/rakazo/trusted-ca/bundle.pem",
    });
    expect(await trustedCaEnvironment(ctx, ref, stored, {})).toMatchObject({
      NODE_EXTRA_CA_CERTS: "/home/rakazo/.local/share/rakazo/trusted-ca/extra.pem",
    });
    expect(box.requests).toHaveLength(1);
    expect(db.updates).toEqual([
      { where: { id: "computer" }, data: { trustedCaSyncedAt: expect.any(Date) } },
    ]);
  });

  it("leaves the command as it was when setup fails or nothing is trusted", async () => {
    const stored = { id: "computer", userId: "owner" };
    const failed = run(sandbox(1), prisma([{ fingerprint: CA_FINGERPRINT, pem: CA }]));
    expect(await trustedCaEnvironment(failed, ref, stored, { KEEP: "1" })).toEqual({ KEEP: "1" });
    const box = sandbox();
    expect(await trustedCaEnvironment(run(box, prisma([])), ref, stored, {})).toEqual({});
    expect(box.requests).toEqual([]);
  });
});
