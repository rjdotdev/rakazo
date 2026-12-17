import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

const SHOWN_MS = 3500;

/** Says the page's figures just changed, for a few seconds near the header. */
export function PageDataNote({ update }: { update: { live: boolean; count: number } | null }) {
  const { t } = useLingui();
  const [hidden, setHidden] = useState<number | null>(null);
  useEffect(() => {
    if (!update) return;
    const timer = setTimeout(() => setHidden(update.count), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [update]);
  if (!update || hidden === update.count) return null;
  return (
    <div
      role="status"
      className="pointer-events-none absolute inset-x-0 top-2 flex justify-center px-3 motion-safe:animate-in motion-safe:fade-in"
    >
      <div className="rounded-full border bg-popover px-3 py-1.5 text-body-sm font-medium text-popover-foreground shadow-md">
        {update.live ? t`Live data updated` : t`Page data updated`}
      </div>
    </div>
  );
}
