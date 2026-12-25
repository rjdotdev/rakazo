import { posix } from "node:path";

const NAME_BEFORE = /[\p{L}\p{N}\p{M}_./\\-]$/u;
const NAME_AFTER = /^(?:[\w/\\-]|\.\w)/;

/**
 * The listed files a report names, by path or by a file name of its own. A name that fits several
 * files comes back once, as ambiguous.
 */
export function namedFiles<File extends { path: string }>(report: string, files: File[]) {
  const names = new Set(files.map((file) => posix.basename(file.path)));
  const named = new Map<string, File & { ambiguous?: boolean }>();
  let text = report;
  // The longest first, so "a.png" is not found again inside "my a.png".
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const matches = files.filter((file) => posix.basename(file.path) === name);
    const cited = matches.filter((file) => report.includes(file.path));
    for (const file of cited) named.set(file.path, file);
    // Without an extension a name can be an ordinary word.
    if (!name.includes(".")) continue;
    const parts = text.split(name);
    const kept = [parts[0]!];
    let bare = false;
    for (const part of parts.slice(1)) {
      if (NAME_BEFORE.test(kept.at(-1)!.slice(-2)) || NAME_AFTER.test(part)) {
        kept.push(`${kept.pop()}${name}${part}`);
      } else {
        bare = true;
        kept.push(part);
      }
    }
    text = kept.join("\n");
    if (!bare || cited.length) continue;
    const [file, other] = matches;
    named.set(file!.path, other ? { ...file!, ambiguous: true } : file!);
  }
  // In the order the provider lists them.
  return files.flatMap((file) => named.get(file.path) ?? []);
}
