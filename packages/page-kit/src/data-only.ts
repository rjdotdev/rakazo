import { isDeepStrictEqual } from "node:util";
import { declaredObject, SOURCES_PRAGMA } from "./compile.js";

/** What a source holds as data: the keys a refresh may replace. Everything else is its declaration. */
const DATA_KEYS = new Set(["value", "snapshot", "asOf"]);

const declaration = (entry: unknown) =>
  entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).filter(([key]) => !DATA_KEYS.has(key)))
    : null;

/**
 * Why `after` is more than a refresh of `before`'s data, or undefined when it is only that. The
 * data block is the page-sources comment: a data-only save may replace the values and readings in
 * it, and nothing else: not the layout around it, not which sources exist, not what a source
 * reads or how it is drawn.
 */
export function dataOnlyProblem(before: string, after: string): string | undefined {
  let old: Record<string, unknown> | null;
  let next: Record<string, unknown> | null;
  try {
    old = declaredObject(before);
    next = declaredObject(after);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  if (!old)
    return "This page has no data block (a page-sources comment), so a data-only save has nothing to change.";
  if (!next) return "A data-only save keeps the page's data block (the page-sources comment).";
  if (before.replace(SOURCES_PRAGMA, "") !== after.replace(SOURCES_PRAGMA, ""))
    return "A data-only save may change only the data block; the layout outside it changed.";
  const ids = Object.keys(old);
  if (ids.length !== Object.keys(next).length || ids.some((id) => !Object.hasOwn(next, id)))
    return "A data-only save cannot add or remove sources.";
  for (const id of ids) {
    if (!isDeepStrictEqual(declaration(old[id]), declaration(next[id])))
      return `A data-only save cannot change how source "${id}" is declared; only its values.`;
  }
  return undefined;
}

/** Whether a page keeps data in a page-sources comment, which a routine's refresh may change. */
export const hasDataBlock = (source: string) => SOURCES_PRAGMA.test(source);
