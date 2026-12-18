import type { PageAction, PageLiveBinding, PageWidgetLayout } from "@rakazo/contracts";
import {
  PAGE_LIVE_ARGS_MAX_BYTES,
  PAGE_LIVE_SOURCES_MAX,
  PAGE_SOURCE_ID_MAX_LENGTH,
  PageLiveBindingSchema,
  pageActionsProblem,
  WidgetLayoutSchema,
} from "@rakazo/contracts";
import type { PageLibrary } from "@rakazo/core/page-viewer";
import { PAGE_LIBRARIES, pageLibrariesHead } from "@rakazo/core/page-viewer";
import { transform } from "sucrase";
import { stampElements } from "./anchors.js";
import { pageShape } from "./shape.js";
import { withDataBlock } from "./viewer-code.js";

export { widgetValues } from "./widget.js";

type DeclaredWidget = PageWidgetLayout & {
  id: string;
  snapshot: unknown;
  live: PageLiveBinding | null;
};

export function pageWidget(source: string): DeclaredWidget | undefined {
  let found: DeclaredWidget | undefined;
  for (const [id, entry] of Object.entries(declaredObject(source) ?? {})) {
    if (!entry || typeof entry !== "object" || !("widget" in entry)) continue;
    if (found) throw new Error("Only one source can define a Home Screen widget.");
    const layout = WidgetLayoutSchema.safeParse(entry.widget);
    if (!layout.success)
      throw new Error(
        "A widget needs layout metrics or list and 1–6 fields with a label and a path array.",
      );
    const record = entry as Record<string, unknown>;
    found = {
      id,
      ...layout.data,
      snapshot: record.value ?? record.snapshot,
      live: liveOf(id, entry),
    };
  }
  return found;
}

/**
 * Page JSX to a CommonJS body. The save check compiles once and keeps the viewer code. The
 * page-sources comment is blanked, line breaks kept, so the viewer never carries a live source's
 * tool or arguments. Every element carries its source range (`data-rk`), which is how a comment
 * picked in the viewer finds its place in the source.
 */
export function compilePageSource(source: string): string {
  const blank = (comment: string) => comment.replace(/[^\n]/g, "");
  return transform(
    stampElements(source).replace(SOURCES_PRAGMA, blank).replace(ACTIONS_PRAGMA, blank),
    {
      transforms: ["jsx", "imports"],
      jsxRuntime: "classic",
      production: true,
      filePath: "page.jsx",
    },
  ).code;
}

/** The write actions a page declares, in a comment of their own on lines of their own. */
const ACTIONS_PRAGMA = /^[ \t]*\/\*(?!\*)[ \t]*page-actions[ \t]*\r?\n([\s\S]*?)\*\/[ \t]*$/m;

export const SOURCES_PRAGMA = /^\uFEFF?\s*\/\*(?!\*)[ \t]*page-sources[ \t]*\r?\n([\s\S]*?)\*\//;

const encoder = new TextEncoder();

export function declaredObject(source: string): Record<string, unknown> | null {
  const match = SOURCES_PRAGMA.exec(source);
  if (!match) return null;
  let declared: unknown;
  try {
    declared = JSON.parse(match[1]!);
  } catch {
    throw new Error("The page-sources comment at the top of the page is not valid JSON.");
  }
  return declared && typeof declared === "object" && !Array.isArray(declared)
    ? (declared as Record<string, unknown>)
    : null;
}

function liveOf(id: string, entry: unknown): PageLiveBinding | null {
  if (!entry || typeof entry !== "object" || !Object.hasOwn(entry, "live")) return null;
  if (id.length > PAGE_SOURCE_ID_MAX_LENGTH) {
    throw new Error(`Source id "${id.slice(0, 20)}…" is longer than ${PAGE_SOURCE_ID_MAX_LENGTH}.`);
  }
  const parsed = PageLiveBindingSchema.safeParse((entry as { live: unknown }).live);
  if (!parsed.success) {
    throw new Error(
      `Source "${id}": live must be {"tool": string, "args"?: object, "refreshSeconds"?: whole number of seconds}.`,
    );
  }
  if (
    parsed.data.args !== undefined &&
    encoder.encode(JSON.stringify(parsed.data.args)).length > PAGE_LIVE_ARGS_MAX_BYTES
  ) {
    throw new Error(`Source "${id}": live args are over ${PAGE_LIVE_ARGS_MAX_BYTES} bytes.`);
  }
  return parsed.data;
}

/**
 * The write actions a page declares, by id, checked for shape and size. They are read back from
 * the stored source whenever a viewer asks to run one, never from the viewer, and the viewer code
 * carries none of them.
 */
export function pageActions(source: string): Record<string, PageAction> {
  const match = ACTIONS_PRAGMA.exec(source);
  if (!match) return {};
  let declared: unknown;
  try {
    declared = JSON.parse(match[1]!);
  } catch {
    throw new Error("The page-actions comment is not valid JSON.");
  }
  const problem = pageActionsProblem(declared);
  if (problem) throw new Error(problem);
  return declared as Record<string, PageAction>;
}

/**
 * The live bindings a page declares, by source id, checked for shape and size. They are read back
 * from the stored source whenever a viewer asks for a live value, never from the viewer.
 */
export function pageLiveBindings(source: string): Record<string, PageLiveBinding> {
  const declared = declaredObject(source);
  const bindings: Record<string, PageLiveBinding> = Object.create(null);
  for (const [id, entry] of Object.entries(declared ?? {})) {
    const live = liveOf(id, entry);
    if (live) bindings[id] = live;
  }
  if (Object.keys(bindings).length > PAGE_LIVE_SOURCES_MAX) {
    throw new Error(`A page declares at most ${PAGE_LIVE_SOURCES_MAX} live sources.`);
  }
  return bindings;
}

/**
 * A page may open with a comment declaring data sources: `/* page-sources` then a JSON object
 * of snapshots keyed by id. useSource reads them back. A source with `live` is also refreshed by
 * the host; the viewer code keeps only whether it is live and how often, never the tool or args.
 * Returns the sources as JSON, or "" when the page declares none.
 */
export function declaredSources(source: string): string {
  const declared = declaredObject(source);
  if (!declared) return "";
  pageWidget(source);
  const bindings = pageLiveBindings(source);
  const visible = Object.fromEntries(
    Object.entries(declared).map(([id, entry]) => {
      const live = bindings[id];
      if (!live || !entry || typeof entry !== "object") return [id, entry];
      const { live: _live, ...rest } = entry as Record<string, unknown>;
      return [id, { ...rest, live: { refreshSeconds: live.refreshSeconds } }];
    }),
  );
  return JSON.stringify(visible);
}

/** The libraries a page imports and the display face its elements name; the host loads only those. */
function pageLibraryNames(source: string): PageLibrary[] {
  const { imports, elements } = pageShape(source);
  const fonts = elements.flatMap((element) =>
    element.tag === "Page" ? [`font-${element.props.font}`] : [],
  );
  return PAGE_LIBRARIES.filter((name) => imports.includes(name) || fonts.includes(name));
}

/**
 * The page as the viewer runs it, compiled here so the viewer ships without the compiler. Its
 * sources come last, on a line of their own (see `viewer-code.ts`), so error line numbers still
 * match the source, and a page that cannot compile becomes code that throws, which the viewer
 * shows as the page's error.
 */
export function pageViewerCode(source: string, compiled?: string): string {
  try {
    return withDataBlock(
      `${pageLibrariesHead(pageLibraryNames(source))}${compiled ?? compilePageSource(source)}`,
      declaredSources(source) || undefined,
    );
  } catch (error) {
    return `throw new Error(${JSON.stringify(error instanceof Error ? error.message : String(error))});`;
  }
}
