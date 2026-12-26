const NOT_SAVED = "Nothing was saved.";

export const PAGE_EDIT_UNREADABLE = `What the user commented on could not be read, so no page and no list can change in this turn. ${NOT_SAVED}`;

export function pageEditOtherPage(pageId: string): string {
  return `The user commented on the page ${pageId}, so this turn saves only that page. ${NOT_SAVED}`;
}

export const PAGE_EDIT_METADATA = `The user commented on parts of the page, so its title, icon and pin stay as they are. ${NOT_SAVED} Save the change without them.`;

export const PAGE_EDIT_GONE = `The parts the user commented on are no longer on the page, so nothing in it can change in this turn. ${NOT_SAVED} Tell the user the page changed meanwhile.`;

const OR_ASK = "If that cannot do it, tell the user what else would change and ask for a yes.";

/** Why a block that one piece of code draws several times has limits of its own. */
const COPIES = {
  entry:
    "The commented block is one of several drawn by the same code: change its listEntry. A look of its own needs that code, so ask first.",
  unknown:
    "The commented block is one of several drawn by the same code, and it cannot be told which data only it uses, so ask first.",
};

/** What a save would change apart from the commented parts, for the bot to leave alone. */
export function pageEditOutside(problem: {
  shared: readonly string[];
  outside: readonly string[];
  copies?: "entry" | "unknown";
  inPlace?: readonly string[];
}): string {
  if (problem.inPlace?.length)
    return `This code changes a value it did not make, which other parts of the page may show too: ${problem.inPlace.join("; ")}. ${NOT_SAVED} Make a new value in the commented code instead: [...list].sort(...), new Date(day), or in reduce ({ ...all, [key]: value }). ${OR_ASK}`;
  const shared = problem.shared.length
    ? [
        `This changes ${problem.shared.join(", ")}, which other parts of the page use too.`,
        "Write the new values into the commented code itself.",
      ]
    : null;
  const what = problem.outside.length ? `: ${problem.outside.join("; ")}` : "";
  const [reason, advice] = shared ?? [
    `This changes the page outside the parts the user commented on${what}.`,
    "Change only commentedSpots and commentedValues: write new values there instead of changing what is handed in, and put null in place of a block to remove.",
  ];
  return `${reason} ${NOT_SAVED} ${problem.copies ? COPIES[problem.copies] : `${advice} ${OR_ASK}`}`;
}

export function pageEditSharedImage(name: string): string {
  return `Image ${name} is also shown outside the parts the user commented on. ${NOT_SAVED} Give the new picture another name and use it in the commented part.`;
}

export function pageEditSharedLists(names: readonly string[]): string {
  return `The page also shows ${names.join(", ")} outside the parts the user commented on, so its records stay as they are in this turn. ${NOT_SAVED} Change the commented part itself. ${OR_ASK}`;
}
