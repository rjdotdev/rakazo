import { useLingui } from "@lingui/react/macro";
import { securityKeyGuardLabels } from "@rakazo/i18n/security-key-guard";
import { Button } from "@rakazo/ui-web";
import { TriangleAlert } from "lucide-react";

export function SecurityKeyWarning({
  open,
  disabled,
  sendDisabled,
  onClear,
  onSendAnyway,
}: {
  open: boolean;
  disabled?: boolean;
  sendDisabled?: boolean;
  onClear: () => void;
  onSendAnyway: () => void;
}) {
  useLingui();
  if (!open) return null;
  const labels = securityKeyGuardLabels();
  return (
    <div
      role="alert"
      data-testid="security-key-warning"
      className="mb-2 flex flex-wrap items-center gap-2 rounded-[14px] border border-warning/40 bg-warning/10 px-3 py-2 text-body-sm text-foreground animate-in fade-in-0 slide-in-from-bottom-1 duration-150 motion-reduce:animate-none"
    >
      <TriangleAlert aria-hidden className="size-4 shrink-0 text-warning" strokeWidth={1.75} />
      <span className="min-w-0 flex-1">{labels.warning}</span>
      <div className="ms-auto flex shrink-0 items-center gap-1.5">
        <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onClear}>
          {labels.clear}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={sendDisabled}
          onClick={onSendAnyway}
        >
          {labels.sendAnyway}
        </Button>
      </div>
    </div>
  );
}
