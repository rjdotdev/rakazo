import type { AgentRunRequest } from "@rakazo/adapter-kit";

/**
 * The `save_page` call a scripted prompt asks for: `call save_page with {...}`, optionally
 * followed by `then say ...`. A page owner's comment request wraps their notes, and a note may
 * carry the call to run and, on the same line, what to say after it.
 */
export function savePageScript(
  words: string,
  parseObject: (text: string) => Record<string, unknown> | undefined,
): AgentRunRequest["script"] {
  // In a group the words open with the mention that picked this bot.
  const direct = /^(?:@\S+\s+)?call save_page with (.+?)(?:\nthen say ([\s\S]+))?$/s.exec(
    words.trim(),
  );
  const noted = direct
    ? null
    : /^I commented on (?:this spot|these \d+ spots) of the page\.[\s\S]*?\bcall save_page with (\{[^\n]*?\})(?: then say ([^\n]+))?$/m.exec(
        words,
      );
  const given = direct ?? noted;
  const args = given ? parseObject(given[1] as string) : undefined;
  if (!args) return undefined;
  return [
    {
      assistant: given?.[2] ?? "Done.",
      toolCalls: [{ name: "save_page", args }],
      complete: true,
    },
  ];
}
