import { useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { MessageCircle } from "lucide-react";
import { IconTooltip } from "../IconTooltip";

/** Turns commenting on parts of the page on and off, with what to do next under it. */
export function PageCommentToggle({
  on,
  disabled,
  hint,
  onToggle,
}: {
  on: boolean;
  /** The page has not drawn yet, or draws with a runtime that knows no comments. */
  disabled: boolean;
  /** Nothing is picked yet, so the button says how to start. */
  hint: boolean;
  onToggle: () => void;
}) {
  const { t } = useLingui();
  const label = on ? t`Done commenting` : t`Comment on a part`;
  return (
    <div className="relative">
      {/* The first Escape is for the mode, not for a tooltip that keyboard focus opened. */}
      <IconTooltip label={label} openOnFocus={false}>
        <Button
          variant={on ? "default" : "floating"}
          size="icon-lg"
          aria-label={label}
          aria-pressed={on}
          aria-keyshortcuts="Meta+Shift+C Control+Shift+C"
          className="rounded-full"
          disabled={disabled}
          onClick={onToggle}
        >
          <MessageCircle className="size-4" strokeWidth={1.75} />
        </Button>
      </IconTooltip>
      <span role="status">
        {on && hint ? (
          <span className="pointer-events-none absolute end-0 top-full mt-2 rounded-lg bg-popover px-2 py-1 text-label whitespace-nowrap text-popover-foreground shadow-md ring-1 ring-foreground/10">
            {t`Click anything to comment`}
          </span>
        ) : null}
      </span>
    </div>
  );
}
