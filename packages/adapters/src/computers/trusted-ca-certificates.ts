import { createHash, X509Certificate } from "node:crypto";
import type { AdapterContext, ComputerRef, SandboxProvider } from "@rakazo/adapter-kit";
import type { TrustedCaCertificate as TrustedCaCertificateDto } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import { sandboxKindCapabilities } from "./sandbox/sandbox-kind-capabilities.js";

/** A certificate authority as computers and connectors load it. */
type TrustedCa = { fingerprint: string; pem: string };

/** What the server keeps of one certificate it accepted. */
type ParsedTrustedCa = TrustedCa & { name: string; expiresAt: Date };

/** A certificate that can't be added, with the reason the person sees. */
export class TrustedCaCertificateError extends ClientError {
  constructor(message: string) {
    super("BAD_REQUEST", message);
    this.name = "TrustedCaCertificateError";
  }
}

const PEM_BLOCK = /-----BEGIN ([A-Z0-9 ]+)-----([^-]*)-----END ([A-Z0-9 ]+)-----/g;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** Below this an RSA key can be factored by a determined attacker. */
const MIN_RSA_BITS = 2048;
const MAX_NAME_CHARS = 200;

function decodeBase64(text: string): Buffer | undefined {
  const compact = text.replace(/\s+/g, "");
  if (!compact || !BASE64.test(compact)) return undefined;
  const der = Buffer.from(compact, "base64");
  // Node skips characters it can't read; the text has to be the certificate and nothing else.
  return der.toString("base64").replace(/=+$/, "") === compact.replace(/=+$/, "") ? der : undefined;
}

function subjectName(certificate: X509Certificate): string {
  const fields = certificate.subject.split("\n").map((line) => {
    const separator = line.indexOf("=");
    return [line.slice(0, separator), line.slice(separator + 1)] as const;
  });
  const name =
    fields.find(([key]) => key === "CN")?.[1] ??
    fields.find(([key]) => key === "O")?.[1] ??
    certificate.subject.replaceAll("\n", ", ");
  return name.trim().slice(0, MAX_NAME_CHARS) || "Certificate authority";
}

/**
 * One CA certificate from what a person pasted or picked: PEM or base64 DER, exactly one
 * certificate and nothing else. Only a currently valid certificate authority with a strong key is
 * accepted, so a server certificate or a private key never ends up trusted by mistake.
 */
export function parseTrustedCaCertificate(text: string, now = new Date()): ParsedTrustedCa {
  const trimmed = text.trim();
  if (/PRIVATE KEY/.test(trimmed)) {
    throw new TrustedCaCertificateError(
      "That file holds a private key. Add the certificate alone, and keep the key private.",
    );
  }
  let der: Buffer | undefined;
  if (trimmed.includes("-----BEGIN")) {
    const blocks = [...trimmed.matchAll(PEM_BLOCK)];
    if (blocks.length !== 1 || blocks[0]?.[1] !== "CERTIFICATE" || blocks[0][3] !== "CERTIFICATE") {
      throw new TrustedCaCertificateError("Add one certificate at a time.");
    }
    der = decodeBase64(blocks[0][2] ?? "");
  } else {
    der = decodeBase64(trimmed);
  }
  let certificate: X509Certificate;
  try {
    if (!der) throw new Error("not base64");
    certificate = new X509Certificate(der);
  } catch {
    throw new TrustedCaCertificateError("That isn't a certificate in PEM or DER format.");
  }
  if (!certificate.ca) {
    throw new TrustedCaCertificateError(
      "That certificate isn't a certificate authority. Add the CA certificate that signed it.",
    );
  }
  const expiresAt = new Date(certificate.validTo);
  if (!(expiresAt.getTime() > now.getTime())) {
    throw new TrustedCaCertificateError("That certificate has expired.");
  }
  if (new Date(certificate.validFrom).getTime() > now.getTime()) {
    throw new TrustedCaCertificateError("That certificate isn't valid yet.");
  }
  const key = certificate.publicKey.asymmetricKeyDetails;
  if (
    (certificate.publicKey.asymmetricKeyType === "rsa" ||
      certificate.publicKey.asymmetricKeyType === "rsa-pss") &&
    (key?.modulusLength ?? 0) < MIN_RSA_BITS
  ) {
    throw new TrustedCaCertificateError("That certificate's key is too weak to trust.");
  }
  return {
    name: subjectName(certificate),
    fingerprint: createHash("sha256").update(certificate.raw).digest("hex"),
    pem: certificate.toString(),
    expiresAt,
  };
}

/** The stored lower-case hex as people read fingerprints: upper case, in pairs. */
export function formatCaFingerprint(fingerprint: string): string {
  return (fingerprint.toUpperCase().match(/.{2}/g) ?? []).join(":");
}

export function trustedCaCertificateDto(row: {
  id: string;
  name: string;
  fingerprint: string;
  expiresAt: Date;
  createdAt: Date;
}): TrustedCaCertificateDto {
  return {
    id: row.id,
    name: row.name,
    fingerprint: formatCaFingerprint(row.fingerprint),
    expiresAt: row.expiresAt.toISOString(),
    addedAt: row.createdAt.toISOString(),
  };
}

/**
 * The CAs one person's computers and connectors trust: theirs alone, never another member's,
 * and not once they have expired. Read across tenants because a Team Computer or a connector
 * serves runs of other members, while trust always follows the owner.
 */
export function loadTrustedCaCertificates(
  prisma: PrismaClient,
  userId: string,
  now = new Date(),
): Promise<TrustedCa[]> {
  return runAsSystem("read the owner's trusted CA certificates", () =>
    prisma.trustedCaCertificate.findMany({
      where: { userId, expiresAt: { gt: now } },
      select: { fingerprint: true, pem: true },
      orderBy: { fingerprint: "asc" },
    }),
  );
}

/** Same list, same order: one string that changes whenever the trusted set does. */
export function trustedCaSetKey(certificates: readonly TrustedCa[]): string {
  return certificates.map((certificate) => certificate.fingerprint).join(",");
}

const NSS_NICKNAME_PREFIX = "rakazo-trusted-ca-";

/**
 * Brings a Linux computer's trust in line with the owner's list, as its own user, with no root:
 *
 * - `extra.pem` holds the owner's CAs, for `NODE_EXTRA_CA_CERTS`.
 * - `bundle.pem` is the system's roots followed by them, for OpenSSL clients (curl, Python, git).
 * - The browser's NSS database (`~/.pki/nssdb`, read by Chromium, Chrome and Brave) gets each CA
 *   as a trust anchor for TLS servers only (`C,,`), under a nickname that names its fingerprint.
 *   CAs this left there earlier that are no longer listed are deleted; others are left alone.
 *
 * An empty list removes all of it. Prints the folder when something is trusted. Runs on one
 * computer take turns where `flock` is installed, and each builds its files in a folder of its own.
 * Every value it reads was written by the server: fingerprints are hex and the certificates are
 * its own PEM.
 */
export const TRUSTED_CA_SYNC_SCRIPT = `set -eu
umask 077
base="$HOME/.local/share/rakazo"
dir="$base/trusted-ca"
nss="$HOME/.pki/nssdb"
prefix=${NSS_NICKNAME_PREFIX}
wanted=" \${RAKAZO_TRUSTED_CA_FINGERPRINTS:-} "
mkdir -p "$base"
# Runs of a shared computer can set it up at the same moment; one at a time.
if command -v flock >/dev/null 2>&1; then
  exec 9>"$base/trusted-ca.lock"
  flock -w 25 9
fi
if command -v certutil >/dev/null 2>&1 && [ -f "$nss/cert9.db" ]; then
  certutil -L -d "sql:$nss" | awk -v p="$prefix" 'index($1, p) == 1 { print $1 }' | while read -r nick; do
    fingerprint=\${nick#$prefix}
    case "$wanted" in
      *" $fingerprint "*) ;;
      *) certutil -D -d "sql:$nss" -n "$nick" ;;
    esac
  done
fi
if [ -z "\${RAKAZO_TRUSTED_CA_FINGERPRINTS:-}" ]; then
  rm -rf "$dir"
  exit 0
fi
mkdir -p "$dir"
work=$(mktemp -d "$dir/.work.XXXXXX")
trap 'rm -rf "$work"' EXIT
printf '%s\\n' "$RAKAZO_TRUSTED_CA_PEMS" > "$work/extra.pem"
system=
for candidate in /etc/ssl/certs/ca-certificates.crt /etc/pki/tls/certs/ca-bundle.crt /etc/ssl/cert.pem; do
  if [ -r "$candidate" ]; then system=$candidate; break; fi
done
{
  if [ -n "$system" ]; then cat "$system"; echo; fi
  cat "$work/extra.pem"
} > "$work/bundle.pem"
if command -v certutil >/dev/null 2>&1; then
  mkdir -p "$nss"
  [ -f "$nss/cert9.db" ] || certutil -N -d "sql:$nss" --empty-password
  awk -v d="$work" '/-----BEGIN CERTIFICATE-----/ { n++; f = d "/ca-" n ".pem" } f { print > f } /-----END CERTIFICATE-----/ { close(f); f = "" }' "$work/extra.pem"
  n=0
  for fingerprint in $RAKAZO_TRUSTED_CA_FINGERPRINTS; do
    n=$((n + 1))
    certutil -L -d "sql:$nss" -n "$prefix$fingerprint" >/dev/null 2>&1 ||
      certutil -A -d "sql:$nss" -n "$prefix$fingerprint" -t "C,," -i "$work/ca-$n.pem"
  done
fi
mv -f "$work/extra.pem" "$dir/extra.pem"
mv -f "$work/bundle.pem" "$dir/bundle.pem"
printf '%s\\n' "$dir"
`;

/** The script runs a few local commands; a computer that takes longer is in trouble anyway. */
const SYNC_TIMEOUT_MS = 30_000;

/** Whether Rakazo sets up trust on this kind of computer: its own Linux cloud computers only. */
export function computerTakesTrustedCas(kind: string): boolean {
  const capabilities = sandboxKindCapabilities(kind);
  return !(capabilities.nativeShell || capabilities.runsOnUserMachine || capabilities.unavailable);
}

/**
 * Installs exactly `certificates` on the computer, removing any it holds from before. Answers the
 * folder holding the PEM files, or undefined once nothing is trusted.
 */
export async function installTrustedCaCertificates(
  sandbox: SandboxProvider,
  computer: ComputerRef,
  certificates: readonly TrustedCa[],
  context: AdapterContext,
): Promise<string | undefined> {
  let stdout = "";
  let exitCode: number | undefined;
  for await (const event of sandbox.execute(
    computer,
    {
      argv: ["sh", "-c", TRUSTED_CA_SYNC_SCRIPT],
      cwd: ".",
      env: {
        RAKAZO_TRUSTED_CA_FINGERPRINTS: certificates.map((c) => c.fingerprint).join(" "),
        RAKAZO_TRUSTED_CA_PEMS: certificates.map((c) => c.pem.trim()).join("\n"),
      },
      timeoutMs: SYNC_TIMEOUT_MS,
    },
    context,
  )) {
    if (event.type === "stdout") stdout += event.data;
    if (event.type === "exit") exitCode = event.code;
  }
  if (exitCode !== 0) {
    throw new Error(`Trusted CA certificate setup exited with ${exitCode ?? "no code"}`);
  }
  if (certificates.length === 0) return undefined;
  const folder = stdout.trim().split("\n").at(-1)?.trim();
  if (!folder?.startsWith("/")) throw new Error("Trusted CA certificate setup named no folder");
  return folder;
}

/**
 * Marks a computer as holding trusted CAs, so a later start takes them off again once the owner
 * removes every one. Whatever installs them records it.
 */
export function recordTrustedCasInstalled(prisma: PrismaClient, computerId: string) {
  return runAsSystem("record trusted CA certificates on a computer", () =>
    prisma.computer.updateMany({
      where: { id: computerId },
      data: { trustedCaSyncedAt: new Date() },
    }),
  );
}

/** Where a shell command's TLS clients find the owner's CAs on top of the system's roots. */
export function trustedCaShellEnvironment(folder: string): Record<string, string> {
  const bundle = `${folder}/bundle.pem`;
  return {
    NODE_EXTRA_CA_CERTS: `${folder}/extra.pem`,
    SSL_CERT_FILE: bundle,
    REQUESTS_CA_BUNDLE: bundle,
    CURL_CA_BUNDLE: bundle,
    GIT_SSL_CAINFO: bundle,
  };
}

/**
 * Run as a computer starts or is reused, before its browser opens: puts the owner's CAs on it,
 * or takes them off when the owner has removed every one. A computer whose owner never had any
 * is not touched, so this costs nothing for everyone else.
 */
export async function syncComputerTrustedCas(
  deps: { prisma: PrismaClient; sandbox: SandboxProvider },
  computer: { id: string; userId: string; trustedCaSyncedAt: Date | null },
  ref: ComputerRef,
  context: AdapterContext,
): Promise<void> {
  if (!computerTakesTrustedCas(ref.kind)) return;
  const started = new Date();
  const certificates = await loadTrustedCaCertificates(deps.prisma, computer.userId, started);
  if (certificates.length === 0 && !computer.trustedCaSyncedAt) return;
  await installTrustedCaCertificates(deps.sandbox, ref, certificates, context);
  if (certificates.length > 0) {
    await recordTrustedCasInstalled(deps.prisma, computer.id);
    return;
  }
  // An install that finished after this one began keeps its mark, so its CAs are still taken
  // off later if the owner removes them.
  await runAsSystem("record trusted CA certificates on a computer", () =>
    deps.prisma.computer.updateMany({
      where: { id: computer.id, trustedCaSyncedAt: { lte: started } },
      data: { trustedCaSyncedAt: null },
    }),
  );
}
