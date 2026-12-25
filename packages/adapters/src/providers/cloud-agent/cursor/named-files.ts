/** A letter, digit or path before a name makes it part of a longer one, except in scripts that join words. */
const NAME_BEFORE =
  /(?![\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}\p{scx=Thai}\p{scx=Arab}\p{scx=Hebr}])[\p{L}\p{N}\p{M}_./\\-]$/u;
const NAME_AFTER = /^(?:[\w/\\-]|\.\w)/;
const RELATIVE = /(?<![\w./\\-])(?:\.{1,2}\/)+$/;

/** A path as text, a link, Markdown and HTML write it. */
function spellings(path: string) {
  return new Set([
    path,
    encodeURI(path.replace(/\p{Surrogate}/gu, "\ufffd")),
    path.replaceAll("_", "\\_"),
    `_${path}_`,
    path.replaceAll("&", "&amp;"),
  ]);
}

/**
 * The listed files a report names, by path, whole or without its leading folders. A name that fits
 * several files comes back once, as ambiguous.
 */
export function namedFiles<File extends { path: string }>(report: string, files: File[]) {
  const names = new Map<string, { whole: boolean; matches: File[] }>();
  for (const file of files) {
    const parts = file.path.normalize().split("/");
    for (let from = 0; from < parts.length; from += 1) {
      // Without an extension a bare name can be an ordinary word.
      if (from && from === parts.length - 1 && !parts[from]!.includes(".")) continue;
      for (const text of spellings(parts.slice(from).join("/"))) {
        const same = names.get(text);
        if (!from) names.set(text, { whole: true, matches: [file] });
        else if (!same) names.set(text, { whole: false, matches: [file] });
        else if (!same.whole) same.matches.push(file);
      }
    }
  }
  const named = new Map<File, File & { ambiguous?: boolean }>();
  let rest = report.normalize();
  // The longest first, each place read once, so "a.png" is not found again inside "my a.png".
  for (const [text, { whole, matches }] of [...names].sort(([a], [b]) => b.length - a.length)) {
    const [start, ...parts] = rest.split(text);
    const kept = [start!];
    for (const part of parts) {
      const before = kept.at(-1)!.slice(-20).replace(RELATIVE, "");
      // A whole path follows the folder it has on the agent's machine.
      const inside = NAME_BEFORE.test(before) && !(whole && before.endsWith("/"));
      if (inside || NAME_AFTER.test(part)) {
        kept.push(`${kept.pop()}${text}${part}`);
        continue;
      }
      kept.push(part);
      if (matches.some((file) => named.has(file))) continue;
      const file = matches[0]!;
      named.set(file, matches.length > 1 ? { ...file, ambiguous: true } : file);
    }
    rest = kept.join("\n");
  }
  // In the order the provider lists them.
  return files.flatMap((file) => named.get(file) ?? []);
}
