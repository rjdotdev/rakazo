const NOT_SAVED = "Nothing was saved.";

export const PAGE_EDIT_UNREADABLE = `What the user commented on could not be read, so no page and no list can change in this turn. ${NOT_SAVED}`;

export function pageEditOtherPage(pageId: string): string {
  return `The user commented on the page ${pageId}, so this turn saves only that page. ${NOT_SAVED}`;
}

export const PAGE_EDIT_METADATA = `The user commented on parts of the page, so its title, icon and pin stay as they are. ${NOT_SAVED} Save the change without them.`;

export const PAGE_EDIT_GONE = `The parts the user commented on are no longer on the page, so nothing in it can change in this turn. ${NOT_SAVED} Tell the user the page changed meanwhile.`;

const OR_TELL = "or tell the user what else would have to change.";

/** Why a block that one piece of code draws several times has limits of its own. */
const COPIES = {
  entry:
    "The commented block is one of several drawn by the same code: change its listEntry; the shared code may only start to read a field that no other entry has.",
  unknown:
    "The commented block is one of several drawn by the same code, and it cannot be told which data only it uses, so that code stays as it is.",
};

/** What a save would change apart from the commented parts, for the bot to leave alone. */
export function pageEditOutside(problem: {
  shared: readonly string[];
  outside: readonly string[];
  copies?: "entry" | "unknown";
}): string {
  const shared = problem.shared.length
    ? [
        `This changes ${problem.shared.join(", ")}, which other parts of the page use too.`,
        "Write the values into the commented part itself,",
      ]
    : null;
  const what = problem.outside.length ? `: ${problem.outside.join("; ")}` : "";
  const [reason, advice] = shared ?? [
    `This changes the page outside the parts the user commented on${what}.`,
    "Keep everything apart from commentedSpots and commentedValues exactly as it is,",
  ];
  const copies = problem.copies ? ` ${COPIES[problem.copies]}` : "";
  return `${reason} ${NOT_SAVED} ${advice} ${OR_TELL}${copies}`;
}

export function pageEditSharedImage(name: string): string {
  return `Image ${name} is also shown outside the parts the user commented on. ${NOT_SAVED} Give the new picture another name and use it in the commented part.`;
}

export function pageEditSharedLists(names: readonly string[]): string {
  return `The page also shows ${names.join(", ")} outside the parts the user commented on, so its records stay as they are in this turn. ${NOT_SAVED} Change the commented part itself, ${OR_TELL}`;
}
