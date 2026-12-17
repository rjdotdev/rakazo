import type { PageActionPreview } from "@rakazo/contracts";
import { humanizeToolName } from "@rakazo/core";

/**
 * One run of a page's write action for its owner, in the order every app asks: what it would do;
 * if the page's actions are not allowed yet (first use, or the declaration changed), allowing
 * them as a set; then confirming this run. The run carries the confirmation of the preview the
 * owner said yes to. Resolves with what ran, or null when the owner said no. A refusal or a
 * failure throws; nothing runs before the last yes.
 */
export async function runConfirmedPageAction({
  preview,
  allow,
  run,
  ask,
  onRunning,
}: {
  preview: () => Promise<PageActionPreview>;
  allow: () => Promise<unknown>;
  run: (confirmation: string) => Promise<{ pending?: boolean; operationId?: string }>;
  ask: (kind: "allow" | "run", preview: PageActionPreview) => Promise<boolean>;
  onRunning: () => void;
}) {
  const offered = await preview();
  const shown = {
    ...offered,
    details: offered.details.map(({ name, value }) => ({
      name: name.includes("_") ? humanizeToolName(name) : name,
      value,
    })),
  };
  if (shown.consent) {
    if (!(await ask("allow", shown))) return null;
    await allow();
  }
  if (!(await ask("run", shown))) return null;
  onRunning();
  const result = await run(shown.confirmation);
  return { ...shown, ...result };
}
