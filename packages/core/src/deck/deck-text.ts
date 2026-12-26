/** Exact spacing in the file, so a replacement font cannot make the text taller. */
export const lineHeight = (size: number) => Math.round(size * 1.25);
export const paragraphGap = (size: number) => Math.round(size * 0.5);
/** What stands before each paragraph of a list. */
export type Marks = "bullet" | "number";
export const markIndent = (size: number, marks: Marks | undefined, count: number) =>
  Math.round(size * (marks === "number" ? (count > 9 ? 1.8 : 1.3) : marks ? 1.1 : 0));
/** Share of a box's width text may fill when checked: the rest covers a slightly wider font. */
export const CHECKED_WIDTH = 0.9;

/**
 * Arial's advance widths in thousandths of the font size, regular then bold, from a first character
 * on: Latin, Greek, Cyrillic and Hebrew. Accented letters are counted by their base letter, so they
 * have none of their own.
 */
const WIDTHS = [
  {
    first: 0x20,
    regular:
      "278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584",
    bold: "278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584",
  },
  {
    first: 0x391,
    regular:
      "667 667 551 668 667 611 722 778 278 667 668 833 722 650 778 722 667 0 618 611 667 798 667 835 748 278 667 578 446 556 222 547 578 575 500 557 446 441 556 556 222 500 500 576 500 448 556 690 569 482 617 395 547 648 525 713 781",
    bold: "722 722 601 719 667 611 722 778 278 722 667 833 722 644 778 722 667 0 600 611 667 821 667 809 802 278 667 615 451 611 278 582 615 610 556 606 475 460 611 541 278 558 556 612 556 445 611 766 619 520 684 446 582 715 576 753 845",
  },
  {
    first: 0x400,
    regular:
      "0 667 865 542 719 667 278 278 500 1057 1010 854 583 0 635 719 667 656 667 542 677 667 923 604 719 719 583 656 833 722 778 719 667 722 611 635 760 667 740 667 917 938 792 885 656 719 1010 722 556 573 531 365 583 556 669 458 559 559 438 583 688 552 556 542 556 500 458 500 823 500 573 521 802 823 625 719 521 510 750 542 0 556 556 365 510 500 222 278 222 906 812 556 438 0 500 552",
    bold: "0 669 885 567 711 667 278 276 556 1094 1062 875 610 0 622 719 722 719 722 567 712 667 904 626 719 719 610 702 833 722 778 719 667 722 611 622 854 667 730 703 1005 1019 870 979 719 711 1031 719 556 618 615 417 635 556 709 497 615 615 500 635 740 604 611 604 611 556 490 556 875 556 615 581 833 844 729 854 615 552 854 583 0 556 611 417 552 556 278 281 278 969 906 611 500 0 556 604",
  },
  {
    first: 0x5d0,
    regular:
      "563 542 399 508 602 247 382 599 590 247 509 461 463 599 601 247 353 574 529 566 546 461 479 550 509 694 643",
    bold: "583 576 457 550 614 273 413 616 626 273 521 491 496 611 630 273 386 613 543 594 587 500 512 573 521 715 673",
  },
].map(({ first, regular, bold }) => ({
  first,
  regular: regular.split(" ").map(Number),
  bold: bold.split(" ").map(Number),
}));
/**
 * An Arabic letter takes another form at the end of its word. Widths of Arial's letters: regular
 * inside a word and at its end, then bold.
 */
const ARABIC_LETTERS: [widths: number[], letters: string][] = [
  [[413, 413, 469, 469], "ء"],
  [[229, 229, 234, 234], "ا"],
  [[244, 713, 271, 649], "بتثپ"],
  [[375, 375, 415, 415], "ة"],
  [[530, 563, 523, 577], "جحخچ"],
  [[337, 337, 343, 343], "دذ"],
  [[489, 489, 433, 433], "رزژ"],
  [[531, 821, 608, 899], "سش"],
  [[846, 1098, 771, 1062], "صض"],
  [[582, 582, 523, 523], "طظ"],
  [[526, 544, 541, 541], "عغ"],
  [[268, 789, 324, 758], "ف"],
  [[268, 582, 324, 612], "ق"],
  [[394, 601, 360, 541], "ك"],
  [[207, 506, 234, 451], "ل"],
  [[394, 338, 415, 360], "م"],
  [[244, 526, 271, 541], "ن"],
  [[450, 375, 469, 415], "ه"],
  [[432, 432, 451, 451], "و"],
  [[638, 638, 645, 645], "ى"],
  [[244, 638, 271, 645], "يی"],
  [[515, 933, 542, 879], "کگ"],
];
const ARABIC_WIDTHS = new Map(
  ARABIC_LETTERS.flatMap(([widths, letters]) =>
    Array.from(letters, (letter) => [letter, widths] as const),
  ),
);
/** How much smaller a common font without Arial's narrow Arabic must be to take the same width. */
export const arabicScale = (text: string, bold: boolean) =>
  /\p{Script=Arabic}/u.test(text) ? (bold ? 0.65 : 0.74) : undefined;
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

/** The look of large text: Times New Roman italic for `serif`, otherwise Arial. */
export type DisplayFace = { bold?: boolean; serif?: boolean };
/** Times New Roman italic's widths from the space on, then those of common signs outside ASCII. */
const SERIF_WIDTHS =
  "250 333 420 500 500 833 778 214 333 333 500 675 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 675 675 675 500 920 611 611 667 722 611 611 722 722 333 444 667 556 833 667 722 611 722 611 500 556 722 611 833 611 556 556 389 278 389 422 500 333 500 500 444 500 444 278 500 500 278 278 444 278 722 500 500 500 500 389 389 278 500 444 667 444 444 389 400 275 400 541"
    .split(" ")
    .map(Number);
const SERIF_SIGNS: Record<string, number> = {
  "‘": 333,
  "’": 333,
  "“": 556,
  "”": 556,
  "–": 500,
  "—": 889,
  "…": 889,
  "£": 500,
  "€": 500,
};
const letters = (text: string) => Array.from(text.normalize("NFD").replace(/\p{Mark}/gu, ""));
const serifWidth = (char: string) =>
  SERIF_WIDTHS[char.charCodeAt(0) - 0x20] ?? SERIF_SIGNS[char] ?? 0;
/** Whether the italic has every letter of a text. The others keep Arial, never a slanted copy. */
const hasSerif = (text: string) => letters(text).every(serifWidth);

/** Vowel signs that stand beside their letter in scripts with wide letters, and a keycap emoji. */
const WIDE_MARK =
  /\u20e3|(?=\p{Mc})[\p{Script=Tamil}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Myanmar}]/u;

/** About the width of the drawn text; fitText keeps spare width for the difference. */
export function textWidth(text: string, size: number, bold: boolean): number {
  // NFD splits accents off their letter, and a Korean syllable into letters whose first counts for
  // the whole.
  const chars = Array.from(text.normalize("NFD")).filter(
    (char) =>
      WIDE_MARK.test(char) ||
      !/[\p{Mark}\p{Default_Ignorable_Code_Point}\u1160-\u11ff]/u.test(char),
  );
  const width = chars.reduce(
    (sum, char, index) => sum + charWidth(char, chars[index + 1], bold),
    0,
  );
  return (width * size) / 1000;
}

function charWidth(char: string, next: string | undefined, bold: boolean): number {
  const arabic = ARABIC_WIDTHS.get(char);
  if (arabic) {
    const ends = !next || !/\p{Script=Arabic}/u.test(next);
    return arabic[(bold ? 2 : 0) + (ends ? 1 : 0)]!;
  }
  const code = char.codePointAt(0)!;
  const table = WIDTHS.findLast(({ first }) => first <= code);
  const known = table?.[bold ? "bold" : "regular"][code - table.first] ?? PUNCTUATION[char];
  if (known) return known;
  if (WIDE_MARK.test(char)) return 700;
  if (/[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Hebrew}\p{Script=Arabic}]/u.test(char))
    return 700;
  return /\p{Extended_Pictographic}/u.test(char) ? 1400 : 1000;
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
  { bold = false, marks }: { bold?: boolean; marks?: Marks },
):
  | { size: number; pitch: number; gap: number; paragraphs: { text: string; lines: string[] }[] }
  | { lines: number; most: number; whole: number } {
  let over = { lines: 0, most: 0, whole: 0 };
  for (const size of sizes) {
    const width = box.w - markIndent(size, marks, texts.length);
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
        pitch: lineHeight(size),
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

/** Scripts whose capitals and signs leave room for tight lines. A mark above or below needs more. */
const TIGHT =
  /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Common}]*$/u;

/**
 * Large text in as few lines as its size allows: each group of sizes is tried with one line, then
 * two about as wide, then more, before the next group. Undefined when it fits in none.
 */
export function fitDisplay(
  text: string,
  box: { w: number; h: number },
  sizes: number[][],
  {
    bold = false,
    serif = false,
    leading,
    most = 3,
  }: DisplayFace & { leading: number; most?: number },
): { size: number; pitch: number; lines: string[]; serif: boolean } | undefined {
  const parts = pieces(text);
  const italic = serif && hasSerif(text);
  // The reader may lack the italic, or Arial's Arabic, so the text must fit in what replaces them.
  // Widths at size 1000.
  const wider = Math.max(1, CHECKED_WIDTH / (arabicScale(text, bold) ?? 1));
  const measure = (part: string) =>
    Math.max(
      textWidth(part, 1000, bold) * wider,
      italic ? letters(part).reduce((sum, char) => sum + serifWidth(char), 0) : 0,
    );
  const widths = parts.map((part) => ({ all: measure(part), end: measure(part.trimEnd()) }));
  const across = (from: number, to: number) =>
    widths.slice(from, to - 1).reduce((sum, { all }) => sum + all, widths[to - 1]!.end);
  /** Where each line ends. */
  const inTwo = parts.slice(1).reduce(
    (best, _, at) => {
      const wider = Math.max(across(0, at + 1), across(at + 1, parts.length));
      return wider <= best.wider * 1.1 ? { wider, at: at + 1 } : best;
    },
    { wider: Infinity, at: 0 },
  ).at;
  const filled = (room: number) => {
    const ends: number[] = [];
    for (let to = 1, from = 0; to <= parts.length; to += 1)
      if (to === parts.length || across(from, to + 1) > room) {
        ends.push(to);
        from = to;
      }
    return ends;
  };
  const tight = TIGHT.test(text.normalize("NFD"));
  for (const group of sizes)
    for (let count = 1; count <= Math.min(most, parts.length); count += 1)
      for (const size of group) {
        const pitch = tight ? Math.round(size * leading) : lineHeight(size);
        const room = (box.w * CHECKED_WIDTH * 1000) / size;
        const ends = count < 3 ? [inTwo, parts.length].slice(-count) : filled(room);
        const starts = [0, ...ends];
        if (
          ends.length === count &&
          count * pitch <= box.h &&
          ends.every((end, line) => across(starts[line]!, end) <= room)
        )
          return {
            size,
            pitch,
            lines: ends.map((end, line) => parts.slice(starts[line], end).join("").trimEnd()),
            serif: italic,
          };
      }
  return undefined;
}

/** An amount by itself: digits with a sign, a currency, a percent sign or a short magnitude. */
export const isAmount = (text: string) =>
  /^[(+\-−±~]?\s?\p{Sc}?\s?[+\-−]?\p{Nd}[\p{Nd}.,'’٫٬\s]*(?:k|m|bn|b|tn|t|万|億|亿|만|억)?\s?(?:%|‰|٪|\p{Sc})?\)?$/iu.test(
    text,
  );
/** Whether a line runs from the right. An amount never does: its sign would change sides. */
export const runsFromRight = (text: string, rtl: boolean) => rtl && !isAmount(text);
/** One word or amount that can stand alone as a figure. */
export const isFigure = (text: string) => pieces(text).length === 1 || isAmount(text);
