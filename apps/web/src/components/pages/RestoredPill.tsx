import { useLingui } from "@lingui/react/macro";
import { pageVersionTime } from "@rakazo/core";
import { Badge } from "@rakazo/ui-web";
import { CircleCheck } from "lucide-react";

/** Above the input inside an open page's composer, after its page was restored. */
export function RestoredPill({ savedAt }: { savedAt: string }) {
  const { t, i18n } = useLingui();
  const time = pageVersionTime(savedAt, i18n.locale);
  return (
    <div className="basis-full">
      <Badge variant="secondary" role="status" className="bg-success/10 text-success">
        <CircleCheck data-icon="inline-start" />
        {t`Restored the ${time} version`}
      </Badge>
    </div>
  );
}
