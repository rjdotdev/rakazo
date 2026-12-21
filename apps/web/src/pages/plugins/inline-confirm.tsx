import { Trans } from "@lingui/react/macro";
import type { Connection, ConnectionCatalogItem } from "@rakazo/contracts";
import { catalogItemAccounts } from "@rakazo/core";
import { Button } from "@rakazo/ui-web";

/** How many accounts an uninstall removes, or 0 when none is signed in and it needs no confirmation. */
export function uninstallConfirmCount(connections: Connection[], item: ConnectionCatalogItem) {
  if (item.noAuth) return 0;
  const accounts = catalogItemAccounts(connections, item).filter((row) => row.manageable !== false);
  return accounts.some((row) => row.status === "connected") ? accounts.length : 0;
}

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
