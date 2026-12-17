import { isDeepStrictEqual } from "node:util";
import { declaredObject, SOURCES_PRAGMA } from "./compile.js";

const DATA_KEYS = new Set(["value", "snapshot", "asOf"]);

const declaration = (entry: unknown) =>
  entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).filter(([key]) => !DATA_KEYS.has(key)))
    : null;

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

export const hasDataBlock = (source: string) => SOURCES_PRAGMA.test(source);
