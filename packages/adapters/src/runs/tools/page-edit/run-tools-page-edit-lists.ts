import { readCollectionFields } from "@rakazo/db";
import { pageCollectionBindings } from "@rakazo/page-kit/compile";
import { followPageSpots, pageListUses } from "@rakazo/page-kit/page-edit";
import type { RunContext } from "../../assembly/run-context.js";
import { loadPageEdit, versionsSince } from "./run-tools-page-edit.js";
import { PAGE_EDIT_UNREADABLE, pageEditSharedLists } from "./run-tools-page-edit.prompt.js";

/**
 * Why a turn that answers comments on a page may not change this list: another part of the page
 * shows it, by name or through a list that links to it. What cannot be told counts as shown.
 */
export async function pageEditListProblem(
  ctx: RunContext,
  collectionId: string,
): Promise<string | undefined> {
  const edit = await loadPageEdit(ctx);
  if (!edit) return undefined;
  if (edit === "unreadable") return PAGE_EDIT_UNREADABLE;
  const { prisma } = ctx.deps;
  const page = await prisma.page.findFirst({
    where: { id: edit.pageId, spaceId: ctx.run.spaceId },
    select: {
      id: true,
      currentVersion: true,
      versions: { orderBy: { version: "desc" }, take: 1, select: { source: true } },
    },
  });
  const source = page?.versions[0]?.source;
  if (!page || source === undefined) return undefined;
  const bindings = Object.entries(pageCollectionBindings(source));
  const named = bindings.filter(([, binding]) => binding.collection === collectionId);
  if (!named.length) return undefined;

  const spots = await followPageSpots(await versionsSince(ctx, edit, page), edit.spots);
  const uses = await pageListUses(source, spots);
  const rows = await prisma.collection.findMany({
    where: { spaceId: ctx.run.spaceId, id: { in: bindings.map(([, item]) => item.collection) } },
    select: { id: true, fields: true },
  });
  const fields = new Map(rows.map((row) => [row.id, readCollectionFields(row.id, row.fields)]));
  /** The lists shown where these are: themselves, and every list one of them shows links to. */
  const shownWith = (use: "inside" | "outside") => {
    const shown = new Set(bindings.map(([id]) => id).filter((id) => uses.get(id) === use));
    for (const id of shown) {
      const binding = bindings.find(([other]) => other === id)![1];
      const links = (fields.get(binding.collection) ?? []).filter(
        (field) => field.type === "relation" && (binding.fields?.includes(field.id) ?? true),
      );
      for (const [other, { collection }] of bindings)
        if (links.some((field) => field.targetCollectionId === collection)) shown.add(other);
    }
    return shown;
  };
  const inside = shownWith("inside");
  const outside = shownWith("outside");
  const closed = named.map(([id]) => id).filter((id) => !inside.has(id) || outside.has(id));
  return spots.length && !closed.length
    ? undefined
    : pageEditSharedLists(closed.length ? closed : named.map(([id]) => id));
}
