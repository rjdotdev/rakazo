/** attach_file could not read a path inside the bot's home. */
export function attachFileNotFoundError(filePath: string, teamFolder?: string): string {
  const home = teamFolder ? `your home (${teamFolder})` : "your home";
  return `${filePath} was not found in your home or could not be read. A relative path starts at ${home}, not at the folder a shell command ran in.`;
}

/** attach_file was given an absolute path that does not start at the bot's home. */
export function attachFileOutsideHomeError(filePath: string): string {
  return `${filePath} was not found. Only files in your home can be attached, and an absolute path like this one is looked up inside your home. If the file is elsewhere on the computer, copy it into your home first, then attach the copy.`;
}

/** An approved email's file is no longer the one its card showed. */
export const DRAFT_FILE_CHANGED =
  "Nothing was sent: an attached file changed or could not be read after the user approved this email. Do not send it again yet. Tell the user, and that any edits they made are still on that card but a new one will not have them, then ask whether to prepare a new one.";
