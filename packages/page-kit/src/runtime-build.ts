import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PageLibrary } from "@rakazo/core/page-libraries";
import { PAGE_LIBRARIES } from "@rakazo/core/page-libraries";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * The page runtime (React and the kit) as one classic script. The viewer's
 * policy allows only inline scripts, so hosts fetch this text and inline it into the page.
 */
export function buildPageRuntime(): Promise<string> {
  return buildViewerRuntime({ entryPoints: [require.resolve("@rakazo/page-kit/runtime")] });
}

/** A library is the whole package under one global, so a page can import any part of it. */
export const buildPageLibrary = (name: PageLibrary) =>
  buildViewerRuntime({
    stdin: { contents: `export * from "${name}"`, resolveDir: here },
    globalName: `__rakazoLib_${name}`,
  });

export async function buildPageLibraries(): Promise<Record<PageLibrary, string>> {
  const built = await Promise.all(
    PAGE_LIBRARIES.map(async (name) => [name, await buildPageLibrary(name)] as const),
  );
  return Object.fromEntries(built) as Record<PageLibrary, string>;
}

export function buildChartRuntime(): Promise<string> {
  return buildViewerRuntime({ entryPoints: [require.resolve("@rakazo/core/chart-runtime")] });
}

async function buildViewerRuntime(input: object): Promise<string> {
  // Imported on use: a server bundle inlines the built runtime and never loads the bundler.
  const { build } = await import("esbuild");
  const result = await build({
    ...input,
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: ["es2020", "safari15"],
    minify: true,
    jsx: "automatic",
    legalComments: "eof",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  const [output] = result.outputFiles;
  if (!output) throw new Error("The runtime build produced no output.");
  return output.text;
}
