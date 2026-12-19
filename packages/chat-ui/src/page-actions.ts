import type { PageActionPreview } from "@rakazo/contracts";

export async function runConfirmedPageAction({
  preview,
  allow,
  run,
  ask,
  onRunning,
}: {
  preview: () => Promise<PageActionPreview>;
  allow: () => Promise<unknown>;
  run: (confirmation: string) => Promise<unknown>;
  ask: (kind: "allow" | "run", preview: PageActionPreview) => Promise<boolean>;
  onRunning: () => void;
}): Promise<PageActionPreview | null> {
  const shown = await preview();
  if (shown.consent) {
    if (!(await ask("allow", shown))) return null;
    await allow();
  }
  if (!(await ask("run", shown))) return null;
  onRunning();
  await run(shown.confirmation);
  return shown;
}
