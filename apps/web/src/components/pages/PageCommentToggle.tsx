import { useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { MessageCircle } from "lucide-react";
import { IconTooltip } from "../IconTooltip";

/**
 * Turns the owner's comment mode, which asks the bot to change the spots they point at, on or off: an outline pill beside Share, filled
 * with the accent while comment mode is on.
 */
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
  const label = on ? t`Requesting changes` : t`Request changes`;
  return (
    <IconTooltip label={on ? t`Stop requesting changes` : t`Point at parts of this page to change`}>
      <Button
        variant={on ? "default" : "outline"}
        size={compact ? "icon-lg" : "lg"}
        aria-pressed={on}
        aria-label={compact ? label : undefined}
        className={`rounded-full ${on ? "" : "bg-background"}`}
        onClick={() => onChange(!on)}
      >
        <MessageCircle className="size-4" strokeWidth={1.75} />
        {compact ? null : label}
      </Button>
    </IconTooltip>
  );
}
