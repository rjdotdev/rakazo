/** The first lines of a text, or all of it once the person opened it. */
export function textPreview(
  text: string,
  expanded: boolean,
  { lines, length }: { lines: number; length: number },
) {
  const preview = text
    .split("\n", lines)
    .join("\n")
    .slice(0, length)
    .replace(/[\uD800-\uDBFF]$/, "");
  const long = preview.length < text.length;
  return { text: long && !expanded ? `${preview.trimEnd()}…` : text, long };
}
