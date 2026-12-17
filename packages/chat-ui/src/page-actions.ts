import type { PageActionPreview } from "@rakazo/contracts";
import { humanizeToolName } from "@rakazo/core";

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
