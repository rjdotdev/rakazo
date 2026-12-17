import { useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { MessageSquarePlus } from "lucide-react";
import { IconTooltip } from "../IconTooltip";

/** Turns the owner's comment mode on the open page on or off. */
export function PageCommentToggle({
  on,
  onChange,
  compact = false,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  compact?: boolean;
}) {
  const { t } = useLingui();
  const label = on ? t`Commenting` : t`Comment`;
  return (
    <IconTooltip label={on ? t`Stop commenting` : t`Comment on parts of this page`}>
      <Button
        variant="floating"
        size={compact ? "icon-lg" : "lg"}
        aria-pressed={on}
        aria-label={compact ? label : undefined}
        className={on ? "text-primary! ring-1 ring-primary/50" : undefined}
        onClick={() => onChange(!on)}
      >
        <MessageSquarePlus className="size-4" strokeWidth={1.75} />
        {compact ? null : label}
      </Button>
    </IconTooltip>
  );
}
