import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PageLibrary } from "@rakazo/core/page-libraries";
import { PAGE_LIBRARIES } from "@rakazo/core/page-libraries";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

/** The font file of each display face (`kit/fonts.ts` names the face), embedded in its script. */
const FONT_FILES = {
  "font-serif": ["serif", "fraunces-600.woff2"],
  "font-grotesk": ["grotesk", "space-grotesk-600.woff2"],
  "font-mono": ["mono", "jetbrains-mono-600.woff2"],
} as const;

/**
 * The page runtime (React and the kit) as one classic script. The viewer's
 * policy allows only inline scripts, so hosts fetch this text and inline it into the page.
 */
export function buildPageRuntime(): Promise<string> {
  return buildViewerRuntime("@rakazo/page-kit/runtime");
}

/**
 * A script a page may need. A library is one classic script that leaves it in `__rakazoLib_<name>`;
 * a display face is one that adds its `@font-face`, with the font file embedded.
 */
export async function buildPageLibrary(name: PageLibrary): Promise<string> {
  if (name !== "font-serif" && name !== "font-grotesk" && name !== "font-mono")
    return buildViewerRuntime(name, `__rakazoLib_${name}`);
  const [face, file] = FONT_FILES[name];
  return buildViewerRuntime(
    `import { DISPLAY_FONTS } from "./kit/fonts.js";
import url from "./kit/fonts/${file}";
const style = document.createElement("style");
style.textContent = '@font-face{font-family:"' + DISPLAY_FONTS.${face}.family + '";font-weight:100 900;font-display:swap;src:url(' + url + ') format("woff2")}';
document.head.append(style);`,
    undefined,
    true,
  );
}

/** Every such script, by name, for a build that serves them from memory. */
export async function buildPageLibraries(): Promise<Record<PageLibrary, string>> {
  const built = await Promise.all(
    PAGE_LIBRARIES.map(async (name) => [name, await buildPageLibrary(name)] as const),
  );
  return Object.fromEntries(built) as Record<PageLibrary, string>;
}

export function buildChartRuntime(): Promise<string> {
  return buildViewerRuntime("@rakazo/core/chart-runtime");
}

async function buildViewerRuntime(
  entry: string,
  globalName?: string,
  source = false,
): Promise<string> {
  // Imported on use: a server bundle inlines the built runtime and never loads the bundler.
  const { build } = await import("esbuild");
  const result = await build({
    // A library is the whole package under one global, so a page can import any part of it.
    ...(globalName || source
      ? {
          stdin: {
            contents: source ? entry : `export * from "${entry}"`,
            resolveDir: here,
          },
        }
      : { entryPoints: [require.resolve(entry)] }),
    globalName,
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: ["es2020", "safari15"],
    minify: true,
    jsx: "automatic",
    // The viewer loads nothing from the network, so a font file is embedded in its script.
    loader: { ".woff2": "dataurl" },
    legalComments: "eof",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  const [output] = result.outputFiles;
  if (!output) throw new Error(`The runtime build for ${entry} produced no output.`);
  return output.text;
}
