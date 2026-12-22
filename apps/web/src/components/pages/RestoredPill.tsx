import { useLingui } from "@lingui/react/macro";
import { pageVersionTime } from "@rakazo/core";
import { Badge } from "@rakazo/ui-web";
import { CircleCheck } from "lucide-react";
import { useRestoredNotice } from "../../lib/pages/restored-notice";

/** Above the input of an open page's composer, after its page was restored. */
export function RestoredPill({ pageId }: { pageId: string | null }) {
  const { t, i18n } = useLingui();
  const restored = useRestoredNotice();
  if (!restored || restored.pageId !== pageId) return null;
  const time = pageVersionTime(restored.savedAt, i18n.locale);
  return (
    <Badge variant="outline" role="status" className="mb-2 border-success/40 bg-card text-success">
      <CircleCheck data-icon="inline-start" />
      {t`Restored the ${time} version`}
    </Badge>
  );
}
