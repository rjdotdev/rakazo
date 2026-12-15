import { parseTrustedCaCertificate, trustedCaCertificateDto } from "@rakazo/adapters";
import { TRUSTED_CA_CERTIFICATE_LIMIT } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { isUniqueViolation } from "@rakazo/db";
import type { RouterContext } from "./context.js";

/**
 * The account's own trusted CAs. Its cloud computers and its own remote connectors read them; the
 * computer's or the connector's owner decides whose list applies, never the member running it.
 */
export function trustedCaCertificateRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    trustedCaCertificates: {
      list: authed.trustedCaCertificates.list.handler(async ({ context }) => {
        const rows = await deps.prisma.trustedCaCertificate.findMany({
          where: { userId: context.actor.userId },
          orderBy: { createdAt: "asc" },
        });
        return rows.map(trustedCaCertificateDto);
      }),
      add: authed.trustedCaCertificates.add.handler(async ({ context, input }) => {
        const userId = context.actor.userId;
        const parsed = parseTrustedCaCertificate(input.certificate);
        const existing = () =>
          deps.prisma.trustedCaCertificate.findUnique({
            where: { userId_fingerprint: { userId, fingerprint: parsed.fingerprint } },
          });
        const already = await existing();
        if (already) return trustedCaCertificateDto(already);
        const count = await deps.prisma.trustedCaCertificate.count({ where: { userId } });
        if (count >= TRUSTED_CA_CERTIFICATE_LIMIT) {
          throw new ClientError(
            "BAD_REQUEST",
            `You can add up to ${TRUSTED_CA_CERTIFICATE_LIMIT} certificates. Remove one first.`,
          );
        }
        try {
          return trustedCaCertificateDto(
            await deps.prisma.trustedCaCertificate.create({ data: { userId, ...parsed } }),
          );
        } catch (error) {
          // Added at the same moment from another device.
          const added = isUniqueViolation(error) ? await existing() : null;
          if (!added) throw error;
          return trustedCaCertificateDto(added);
        }
      }),
      remove: authed.trustedCaCertificates.remove.handler(async ({ context, input }) => {
        await deps.prisma.trustedCaCertificate.deleteMany({
          where: { id: input.id, userId: context.actor.userId },
        });
        return { ok: true as const };
      }),
    },
  };
}
