import { Trans, useLingui } from "@lingui/react/macro";
import type { AgentSkillEdit } from "@rakazo/contracts";
import { Button, SectionHeading } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

const MARKS = { same: " ", added: "+", removed: "-" } as const;

export function SkillHistory({
  skillId,
  onChanged,
}: {
  skillId: string;
  onChanged: () => Promise<void>;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const options = queries.agentSkills.history.queryOptions({ input: { skillId } });
  const history = useQuery({ ...options, refetchOnMount: "always" });
  const reapply = useSave({
    save: (edit: AgentSkillEdit, client) => {
      const input = { skillId, editId: edit.id };
      return edit.canRedo ? client.agentSkills.redo(input) : client.agentSkills.rollBack(input);
    },
    failed: t`Could not change this skill`,
    onSaved: async (saved) => {
      queryClient.setQueryData(options.queryKey, saved);
      await onChanged();
    },
  });

  const edits = history.data ?? [];
  if (!history.isError && edits.length === 0) return null;
  return (
    <div className="mt-3" data-testid="skill-history">
      <SectionHeading as="h3" variant="heading">
        <Trans>Changes</Trans>
      </SectionHeading>
      {history.isError ? (
        <Notice tone="error">{errorText(history.error, t`Could not load changes`)}</Notice>
      ) : null}
      {edits.map((edit) => (
        <div key={edit.id} className="mt-2">
          <div className="flex items-center justify-between gap-2 text-body-sm text-muted-foreground">
            <span>
              {edit.editor === "bot" ? t`Bot` : t`Member`}
              <span className="ms-2">{new Date(edit.createdAt).toLocaleString()}</span>
              {edit.undone ? <span className="ms-2">{t`Rolled back`}</span> : null}
            </span>
            {edit.canRollBack || edit.canRedo ? (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={reapply.pending}
                onClick={() => void reapply.run(edit)}
              >
                {edit.canRedo ? <Trans>Redo</Trans> : <Trans>Roll back</Trans>}
              </Button>
            ) : null}
          </div>
          <pre className="overflow-x-auto font-mono text-body-sm leading-relaxed" dir="auto">
            {edit.lines.map((line, index) => (
              <div
                key={index}
                className={
                  line.kind === "added"
                    ? "bg-green-500/15"
                    : line.kind === "removed"
                      ? "bg-red-500/15"
                      : undefined
                }
              >
                {`${MARKS[line.kind]} ${line.text}`}
              </div>
            ))}
          </pre>
        </div>
      ))}
    </div>
  );
}
