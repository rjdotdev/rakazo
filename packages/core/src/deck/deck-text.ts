/** Exact spacing in the file, so a replacement font cannot make the text taller. */
export const lineHeight = (size: number) => Math.round(size * 1.25);
export const paragraphGap = (size: number) => Math.round(size * 0.5);
export const bulletIndent = (size: number) => Math.round(size * 1.1);
/** Share of a box's width text may fill when checked: the rest covers a slightly wider font. */
export const CHECKED_WIDTH = 0.9;

// Arial's advance widths for U+0020 to U+007E, in thousandths of the font size. They come from
// Liberation Sans, which has the same widths.
const REGULAR =
  "278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584"
    .split(" ")
    .map(Number);
const BOLD =
  "278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584"
    .split(" ")
    .map(Number);
// Common punctuation; both weights take the bold width.
const PUNCTUATION: Record<string, number> = {
  "‘": 278,
  "’": 278,
  "“": 500,
  "”": 500,
  "–": 556,
  "€": 556,
  "•": 350,
  "·": 333,
  ß: 611,
};

/** Never narrower than the drawn text, except by the spare width fitText keeps. */
export function textWidth(text: string, size: number, bold: boolean): number {
  let width = 0;
  for (const char of text.normalize("NFD")) {
    const known = (bold ? BOLD : REGULAR)[char.codePointAt(0)! - 32] ?? PUNCTUATION[char];
    if (known !== undefined) width += known;
    // NFD splits a Korean syllable into letters; its first letter counts for the whole.
    else if (/[\p{Mark}\p{Default_Ignorable_Code_Point}\u1160-\u11ff]/u.test(char)) continue;
    else if (/[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Hebrew}\p{Script=Arabic}]/u.test(char))
      width += 700;
    else width += /\p{Extended_Pictographic}/u.test(char) ? 1400 : 1000;
  }
  return (width * size) / 1000;
}

// Chinese and Japanese break between characters, but never before closing punctuation.
const PIECES =
  /[「『（【《〈]*[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}][ー々、。，．！？：；）」』】》〉]*\s*|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+\s*/gu;
const NO_SPACES = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const words = new Intl.Segmenter(undefined, { granularity: "word" });

function pieces(text: string): string[] {
  return (text.match(PIECES) ?? []).flatMap((piece) =>
    NO_SPACES.test(piece) ? Array.from(words.segment(piece), ({ segment }) => segment) : [piece],
  );
}

/** Lines as PowerPoint wraps them; tooWide when one word is wider than the box. */
export function wrapText(
  text: string,
  width: number,
  size: number,
  bold: boolean,
): { lines: string[]; tooWide: boolean } {
  const lines: string[] = [];
  let current = "";
  let used = 0;
  let tooWide = false;
  for (const piece of pieces(text)) {
    const word = textWidth(piece.trimEnd(), size, bold);
    if (word > width) tooWide = true;
    if (current && used + word > width) {
      lines.push(current.trimEnd());
      current = "";
      used = 0;
    }
    current += piece;
    used += textWidth(piece, size, bold);
  }
  return { lines: [...lines, current.trimEnd()], tooWide };
}

/** The largest size at which the paragraphs fit the box, or how much of them fits at the smallest. */
export function fitText(
  texts: string[],
  box: { w: number; h: number },
  sizes: number[],
  { bold = false, bulleted = false }: { bold?: boolean; bulleted?: boolean },
):
  | { size: number; gap: number; paragraphs: { text: string; lines: string[] }[] }
  | { lines: number; most: number; whole: number } {
  let over = { lines: 0, most: 0, whole: 0 };
  for (const size of sizes) {
    const width = box.w - (bulleted ? bulletIndent(size) : 0);
    const checked = texts.map((text) => wrapText(text, width * CHECKED_WIDTH, size, bold));
    const lines = checked.reduce((sum, { lines }) => sum + lines.length, 0);
    let bottom = -paragraphGap(size);
    const cut = checked.findIndex(({ lines }) => {
      bottom += paragraphGap(size) + lines.length * lineHeight(size);
      return bottom > box.h;
    });
    if (cut < 0 && !checked.some(({ tooWide }) => tooWide))
      return {
        size,
        // Spare height goes between the paragraphs, up to about a line.
        gap: Math.min(
          Math.round(size * 1.1),
          Math.floor((box.h - lines * lineHeight(size)) / Math.max(1, texts.length - 1)),
        ),
        paragraphs: texts.map((text) => ({ text, lines: wrapText(text, width, size, bold).lines })),
      };
    over = {
      lines,
      most: Math.floor(box.h / lineHeight(size)),
      whole: cut < 0 ? texts.length : cut,
    };
  }
  return over;
}
