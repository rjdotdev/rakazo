import type { AgentRunRequest } from "@rakazo/adapter-kit";

export function savePageScript(
  words: string,
  parseObject: (text: string) => Record<string, unknown> | undefined,
): AgentRunRequest["script"] {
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
