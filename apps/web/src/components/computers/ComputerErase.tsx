import { i18n } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { eraseComputerError, eraseComputerWarning } from "@rakazo/i18n/computer-usage";
import { Button, toast } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { ConfirmDialog } from "../ConfirmDialog";

/** Deletes everything on the bot's computer. Shown only to someone the server lets erase it. */
export function ComputerErase({ botId }: { botId: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const read = queries.computer.status.queryOptions({ input: { botId } });
  const { data } = useQuery(read);
  // What the person is asked to agree to, fixed while the question is open.
  const [target, setTarget] = useState<{ computerId: string; bots: string[] } | null>(null);
  const labelId = useId();
  const ask = useSave({
    save: (_, rpc) => rpc.computer.status({ botId }),
    write: (status, _, set) => set(read.queryKey, () => status),
    onSaved: ({ computerId, eraseBots }) => {
      if (computerId && eraseBots) setTarget({ computerId, bots: eraseBots });
      else toast.error(t`You can't erase this computer.`);
    },
    failed: t`Something went wrong. Try again.`,
  });
  const erase = useSave({
    save: (expectedComputerId: string, rpc) => rpc.computer.erase({ botId, expectedComputerId }),
    stale: [read.queryKey, queries.computer.homeVersions.queryKey({ input: { botId } })],
    onSaved: () => {
      setTarget(null);
      toast.success(t`Computer erased`);
    },
  });
  if (!target && !(data?.computerId && data.eraseBots)) return null;

  return (
    <div className="flex min-h-12 items-center justify-between gap-3 text-body text-foreground">
      <span id={labelId}>
        <Trans>Computer</Trans>
      </span>
      <Button
        variant="destructive-secondary"
        size="sm"
        className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
        aria-describedby={labelId}
        disabled={ask.pending}
        focusableWhenDisabled
        onClick={() => {
          erase.reset();
          ask.run();
        }}
      >
        <Trash2 data-icon="inline-start" />
        {ask.pending ? <Trans>Checking…</Trans> : <Trans>Erase computer</Trans>}
      </Button>
      {target ? (
        <ConfirmDialog
          onCancel={() => setTarget(null)}
          busy={erase.pending}
          title={<Trans>Erase computer?</Trans>}
          description={eraseComputerWarning(target.bots, i18n.locale)}
          error={erase.error ? eraseComputerError(erase.error) : null}
          confirmLabel={erase.pending ? <Trans>Erasing…</Trans> : <Trans>Erase</Trans>}
          onConfirm={() => erase.run(target.computerId)}
        />
      ) : null}
    </div>
  );
}
