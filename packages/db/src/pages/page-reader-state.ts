import { isDeepStrictEqual } from "node:util";
import type { PageState } from "@rakazo/contracts";
import {
  PAGE_STATE_KEY,
  PAGE_STATE_MAX_BYTES,
  PAGE_STATE_MAX_KEYS,
  PageStateSchema,
  pageStateBytes,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import * as z from "zod";
import {
  JsonColumnMismatchError,
  readJsonColumn,
  reportJsonColumnOnce,
} from "../database/json-column.js";
import type { Prisma } from "../generated/prisma/client.js";

type Db = Prisma.TransactionClient;

export class PageStateLimitError extends ClientError {
  constructor(message: string) {
    super("BAD_REQUEST", message, "PAGE_STATE_LIMIT");
    this.name = "PageStateLimitError";
  }
}

const column = (id: string) => ({ table: "page_reader_states", column: "values", id });

type PageStateEntries = [string, unknown][];

const StoredPageState = z
  .array(z.tuple([z.string().regex(PAGE_STATE_KEY), z.unknown()]))
  .refine((entries) => PageStateSchema.safeParse(Object.fromEntries(entries)).success);

function storedEntries(row: { id: string; values: unknown }, onMismatch: "reject" | "fallback") {
  return readJsonColumn(
    StoredPageState,
    row.values,
    column(row.id),
    onMismatch === "reject" ? "reject" : { fallback: [] },
  );
}

export async function readPageState(db: Db, pageId: string, userId: string): Promise<PageState> {
  const row = await db.pageReaderState.findUnique({
    where: { pageId_userId: { pageId, userId } },
    select: { id: true, values: true },
  });
  return row ? Object.fromEntries(storedEntries(row, "fallback")) : {};
}

export function fitPageState(saved: PageStateEntries, values: PageState): PageStateEntries {
  let kept: PageStateEntries = [
    ...saved.filter(([key]) => !Object.hasOwn(values, key)),
    ...Object.entries(values),
  ];
  const changed = Object.keys(values).length;
  while (
    kept.length > changed &&
    (kept.length > PAGE_STATE_MAX_KEYS ||
      pageStateBytes(Object.fromEntries(kept)) > PAGE_STATE_MAX_BYTES)
  ) {
    kept = kept.slice(1);
  }
  return kept;
}

export async function savePageState(
  db: Db,
  page: { id: string; spaceId: string },
  userId: string,
  values: PageState,
): Promise<void> {
  const row = await db.pageReaderState.findUnique({
    where: { pageId_userId: { pageId: page.id, userId } },
    select: { id: true, values: true },
  });
  // An unreadable row cannot be merged, so the new values replace it; merging the read fallback
  // would write back a value the row never held.
  let saved: PageStateEntries = [];
  if (row) {
    try {
      saved = storedEntries(row, "reject");
    } catch (error) {
      if (!(error instanceof JsonColumnMismatchError)) throw error;
      reportJsonColumnOnce("Replacing unreadable page reader state", error.row);
    }
  }
  const merged = fitPageState(saved, values);
  if (row && isDeepStrictEqual(Object.fromEntries(merged), Object.fromEntries(saved))) return;
  const checked = PageStateSchema.safeParse(Object.fromEntries(merged));
  if (!checked.success) {
    throw new PageStateLimitError(checked.error.issues[0]?.message ?? "Too much to save");
  }
  if (row) {
    await db.pageReaderState.update({
      where: { id: row.id },
      data: { values: merged as Prisma.InputJsonArray },
    });
  } else {
    await db.pageReaderState.create({
      data: {
        pageId: page.id,
        userId,
        spaceId: page.spaceId,
        values: merged as Prisma.InputJsonArray,
      },
    });
  }
}

export async function readActionsConsent(
  db: Db,
  pageId: string,
  userId: string,
): Promise<string | null> {
  const row = await db.pageReaderState.findUnique({
    where: { pageId_userId: { pageId, userId } },
    select: { actionsConsent: true },
  });
  return row?.actionsConsent ?? null;
}

/** Sets a reader's own consent fields; the row is made, with no saved values, if they have none. */
async function writeReaderGrant(
  db: Db,
  page: { id: string; spaceId: string },
  userId: string,
  grant: { actionsConsent: string } | { actionConfirmation: string },
): Promise<void> {
  // Not an upsert: a new row seals its saved values, which the encryption layer cannot do there.
  const row = await db.pageReaderState.findUnique({
    where: { pageId_userId: { pageId: page.id, userId } },
    select: { id: true },
  });
  if (row) {
    await db.pageReaderState.update({ where: { id: row.id }, data: grant });
  } else {
    await db.pageReaderState.create({
      data: { pageId: page.id, userId, spaceId: page.spaceId, values: [], ...grant },
    });
  }
}

/** Records the digest of the actions this reader allowed the page, replacing an older one. */
export function allowPageActions(
  db: Db,
  page: { id: string; spaceId: string },
  userId: string,
  digest: string,
) {
  return writeReaderGrant(db, page, userId, { actionsConsent: digest });
}

/**
 * A reader's one run in progress, as `<stage>:<offer>`: offered when shown, started when spent,
 * done when it finished. A later preview replaces it, so only the last offer can be spent.
 */
export function offerPageAction(
  db: Db,
  page: { id: string; spaceId: string },
  userId: string,
  offer: string,
) {
  return writeReaderGrant(db, page, userId, { actionConfirmation: `offered:${offer}` });
}

/**
 * Spends the shown offer once. Anything but the current offer is "none"; an offer already spent
 * answers "started" (the run may not have finished) or "done", so a repeat never runs it again.
 */
export async function takePageActionOffer(
  db: Db,
  pageId: string,
  userId: string,
  offer: string,
): Promise<"taken" | "started" | "done" | "none"> {
  const { count } = await db.pageReaderState.updateMany({
    where: { pageId, userId, actionConfirmation: `offered:${offer}` },
    data: { actionConfirmation: `started:${offer}` },
  });
  if (count === 1) return "taken";
  const row = await db.pageReaderState.findUnique({
    where: { pageId_userId: { pageId, userId } },
    select: { actionConfirmation: true },
  });
  if (row?.actionConfirmation === `started:${offer}`) return "started";
  return row?.actionConfirmation === `done:${offer}` ? "done" : "none";
}

/** Records that the spent offer's run finished. */
export async function finishPageAction(db: Db, pageId: string, userId: string, offer: string) {
  await db.pageReaderState.updateMany({
    where: { pageId, userId, actionConfirmation: `started:${offer}` },
    data: { actionConfirmation: `done:${offer}` },
  });
}
