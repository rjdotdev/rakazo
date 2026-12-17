import type { PageActionPreview } from "@rakazo/contracts";

/**
 * One run of a page's write action for its owner, in the order every app asks: what it would do;
 * if the page's actions are not allowed yet (first use, or the declaration changed), allowing
 * them as a set; then confirming this run. The run carries the confirmation of the preview the
 * owner said yes to. Resolves with what ran (and a link to what it made, if any), or null when the owner said no. A refusal or a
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
  run: (confirmation: string) => Promise<{ link?: string }>;
  ask: (kind: "allow" | "run", preview: PageActionPreview) => Promise<boolean>;
  onRunning: () => void;
}): Promise<(PageActionPreview & { link?: string }) | null> {
  const shown = await preview();
  if (shown.consent) {
    if (!(await ask("allow", shown))) return null;
    await allow();
  }
  if (!(await ask("run", shown))) return null;
  onRunning();
  const { link } = await run(shown.confirmation);
  return { ...shown, link };
}
