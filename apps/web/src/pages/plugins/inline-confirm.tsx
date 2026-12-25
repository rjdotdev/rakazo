import { Trans } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";

export function InlineConfirm({
  busy,
  onCancel,
  onConfirm,
  children,
}: {
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex shrink-0 gap-2">
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
        <Trans>Cancel</Trans>
      </Button>
      <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={onConfirm}>
        {busy ? <Trans>Removing…</Trans> : children}
      </Button>
    </div>
  );
}
