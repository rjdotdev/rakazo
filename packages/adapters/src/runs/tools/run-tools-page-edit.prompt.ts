const NOT_SAVED = "Nothing was saved.";

export const PAGE_EDIT_UNREADABLE = `What the user commented on could not be read, so no page can be saved in this turn. ${NOT_SAVED}`;

export function pageEditOtherPage(pageId: string): string {
  return `The user commented on the page ${pageId}, so this turn saves only that page. ${NOT_SAVED}`;
}

export const PAGE_EDIT_METADATA = `The user commented on parts of the page, so its title, icon and pin stay as they are. ${NOT_SAVED} Save the change without them.`;

export const PAGE_EDIT_GONE = `The parts the user commented on are no longer on the page, so nothing in it can change in this turn. ${NOT_SAVED} Tell the user the page changed meanwhile.`;

export const PAGE_EDIT_OUTSIDE = `This changes the page outside the parts the user commented on. ${NOT_SAVED} Keep everything outside commentedSpots exactly as it is, or tell the user what else would have to change.`;

export function pageEditShared(names: readonly string[]): string {
  const list = names.join(", ");
  return `This changes ${list}, which other parts of the page use too. ${NOT_SAVED} Write the values into the commented part itself, or tell the user what else would change.`;
}

export function pageEditSharedImage(name: string): string {
  return `Image ${name} is also shown outside the parts the user commented on. ${NOT_SAVED} Give the new picture another name and use it in the commented part.`;
}
