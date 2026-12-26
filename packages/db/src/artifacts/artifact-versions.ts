import {
  MCP_APP_MIME_TYPE,
  SLIDE_SAMPLE_MIME_TYPE,
  STEP_SCREENSHOT_MIME_TYPES,
} from "@rakazo/contracts";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { isForeignKeyViolation, isUniqueViolation } from "../database/prisma-errors.js";
import { storedText } from "../database/text-sanitization.js";

/** Pictures that belong to a message, and go with it: a reply's kept screenshots and slide samples. */
export const MESSAGE_PICTURE_MIME_TYPES = [...STEP_SCREENSHOT_MIME_TYPES, SLIDE_SAMPLE_MIME_TYPE];

/**
 * Files people and bots see. An MCP app's HTML is kept as an artifact only for its chat card, a
 * reply's kept screenshot only for the bot's later turns, and a slide sample only for its message.
 */
export const HIDDEN_ARTIFACT_MIME_TYPES = [MCP_APP_MIME_TYPE, ...MESSAGE_PICTURE_MIME_TYPES];
export const LISTED_ARTIFACT = {
  mimeType: { notIn: HIDDEN_ARTIFACT_MIME_TYPES },
} satisfies Prisma.ArtifactWhereInput;

/**
 * The name as its row stores it: the write repairs it, and the lock and the lookup go by that.
 */
function storedArtifactName(name: string): string {
  return storedText(name, "name");
}

type ArtifactVersionRow = {
  id: string;
  rootArtifactId: string | null;
  version: number;
};

/**
 * The next version of a file, looked up under its name's lock. The transaction holds the lock to its
 * end, so files of one name saved at once wait for each other. One that saves several files looks
 * each up here, always in the same order.
 */
export async function resolveNextArtifactVersion(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  params: {
    spaceId: string;
    botId: string;
    groupId?: string | null;
    memberUserId?: string | null;
    name: string;
    mimeType?: string;
    /** A version's id: the next version of that file, whatever its name and bot. */
    versionOf?: string | null;
  },
): Promise<{ rootArtifactId: string | null; version: number }> {
  // A hidden file never versions a file people see, even one with its name.
  if (params.mimeType && HIDDEN_ARTIFACT_MIME_TYPES.includes(params.mimeType))
    return { rootArtifactId: null, version: 1 };
  const name = storedArtifactName(params.name);
  // Same database `lower()` case fold as the lookup, so matching names serialize on one lock.
  await tx.$queryRaw(Prisma.sql`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${artifactVersionLockPrefix(params)} || lower(${name}), 0)
    )::text AS "lock"
  `);
  const groupId = params.groupId ?? null;
  const groupFilter =
    groupId !== null ? Prisma.sql`"groupId" = ${groupId}` : Prisma.sql`"groupId" IS NULL`;
  // Each member's private files are their own families, apart from shared ones and each other's.
  const memberUserId = params.memberUserId ?? null;
  const memberFilter =
    memberUserId !== null
      ? Prisma.sql`"memberUserId" = ${memberUserId}`
      : Prisma.sql`"memberUserId" IS NULL`;
  const family = Prisma.sql`COALESCE("artifacts"."rootArtifactId", "artifacts"."id")`;
  // Literal case-insensitive equality: Prisma's insensitive `equals` compiles to ILIKE, where `_`
  // and `%` act as wildcards and can merge distinct filenames into one version family.
  // A later version can have a name of its own, so the newest is looked up in the whole family.
  const [previous] = await tx.$queryRaw<ArtifactVersionRow[]>(Prisma.sql`
    SELECT "id", "rootArtifactId", (
      SELECT max(member."version") FROM "artifacts" member
      WHERE COALESCE(member."rootArtifactId", member."id") = ${family}
    ) AS "version"
    FROM "artifacts"
    WHERE "spaceId" = ${params.spaceId}
      AND ${groupFilter}
      AND ${memberFilter}
      AND ${
        params.versionOf
          ? Prisma.sql`${family} = (
              SELECT COALESCE("rootArtifactId", "id") FROM "artifacts" WHERE "id" = ${params.versionOf}
            )`
          : Prisma.sql`"botId" = ${params.botId} AND lower("name") = lower(${name}) AND "standalone" = false`
      }
      AND "mimeType" NOT IN (${Prisma.join(HIDDEN_ARTIFACT_MIME_TYPES)})
    ORDER BY "version" DESC, "createdAt" DESC
    LIMIT 1
  `);
  if (!previous) return { rootArtifactId: null, version: 1 };
  return {
    rootArtifactId: previous.rootArtifactId ?? previous.id,
    version: previous.version + 1,
  };
}

/** The first and the newest version of the file one of whose versions this is. */
export async function artifactHistory(prisma: Pick<PrismaClient, "artifact">, id: string) {
  const select = { id: true, name: true } as const;
  const version = await prisma.artifact.findUnique({
    where: { id },
    select: { ...select, rootArtifact: { select } },
  });
  if (!version) return undefined;
  const first = version.rootArtifact ?? version;
  const newest = await prisma.artifact.findFirst({
    where: { OR: [{ id: first.id }, { rootArtifactId: first.id }] },
    orderBy: { version: "desc" },
    select,
  });
  return { first, newest: newest ?? version };
}

const MAX_VERSION_ALLOCATION_ATTEMPTS = 5;

type ArtifactVersionWrite = {
  rootArtifactId: string | null;
  version: number;
};

// A family is the space's: any member's same-name publish is its next version.
// Same-name publishes queue on the lookup's lock; retry a unique family-version clash, and a file
// deleted meanwhile, whose next version then starts a file of its own.
export async function withResolvedArtifactVersion<T>(
  prisma: Pick<PrismaClient, "$transaction">,
  params: {
    spaceId: string;
    botId: string;
    groupId?: string | null;
    memberUserId?: string | null;
    name: string;
    mimeType?: string;
    versionOf?: string | null;
  },
  attempt: (db: Prisma.TransactionClient, version: ArtifactVersionWrite) => Promise<T>,
  options?: { timeout?: number },
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < MAX_VERSION_ALLOCATION_ATTEMPTS; i++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const version = await resolveNextArtifactVersion(tx, params);
        return await attempt(tx, version);
      }, options);
    } catch (error) {
      if (!isUniqueViolation(error) && !isForeignKeyViolation(error)) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

// Prefix before the database-folded name, keeping the lock identity aligned with the lookup.
function artifactVersionLockPrefix(params: {
  spaceId: string;
  botId: string;
  groupId?: string | null;
  memberUserId?: string | null;
}): string {
  // A shared family keeps the key the previous release takes, so both serialize on one lock.
  const member = params.memberUserId ? [params.memberUserId] : [];
  return [params.spaceId, params.botId, params.groupId ?? "", ...member, ""].join("\u001f");
}
