const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );

/** Words that read the same, or share a long start (a plural, a tense): a small edit. */
const same = (a: string, b: string) =>
  a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)));

/**
 * How much of what `wanted` says `text` still says, from 0 to 1, by words, so a block whose text
 * was reworded a little still matches and an unrelated one does not.
 */
export function textSimilarity(wanted: string, text: string): number {
  const need = words(wanted);
  if (!need.size) return 0;
  const have = [...words(text)];
  let found = 0;
  for (const word of need) if (have.some((other) => same(word, other))) found++;
  return found / need.size;
}

/** The least `textSimilarity` that counts as the same block after an edit. */
export const SAME_TEXT = 0.6;
