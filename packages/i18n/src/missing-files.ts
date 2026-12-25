import { plural, t } from "@lingui/core/macro";
import type { CloudAgentMissingFiles } from "@rakazo/contracts";

/** What a coding agent's card says when files it named are not in the chat. */
export function missingFilesText({ count, names }: CloudAgentMissingFiles) {
  return {
    label: count
      ? plural(count, { one: "# file could not be copied", other: "# files could not be copied" })
      : t`Any files it made could not be copied`,
    names: `${names.join(", ")}${count && count > names.length ? "…" : ""}`,
    open: t`Open agent`,
  };
}
