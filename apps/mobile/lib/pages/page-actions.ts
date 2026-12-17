import { useLingui } from "@lingui/react/macro";
import { runConfirmedPageAction } from "@rakazo/chat-ui/page-actions";
import type { PageActionPreview, PageActionValues } from "@rakazo/contracts";
import type { PageActionStateName } from "@rakazo/core";
import { useRef } from "react";
import { Alert } from "react-native";
import { rpc } from "../api/api";
import { errorText } from "../api/user-error";

type Report = (state: PageActionStateName, message?: string) => void;

/**
 * A page's write actions for its owner, as on the web: the first time a page's actions are used,
 * and again when its declaration changes, the owner allows them as a set in a native alert, and
 * every run is confirmed in one. The page names only an action's id and its declared inputs; the
 * server finds the tool and fixed arguments in the stored page.
 */
export function usePageActions() {
  const { t } = useLingui();
  const busy = useRef(false);

  const ask = (kind: "allow" | "run", preview: PageActionPreview) =>
    new Promise<boolean>((resolve) => {
      const done = (yes: boolean) => () => resolve(yes);
      const buttons = (yesLabel: string) => [
        { text: t`Cancel`, style: "cancel" as const, onPress: done(false) },
        { text: yesLabel, onPress: done(true) },
      ];
      if (kind === "allow") {
        const actions = (preview.consent ?? []).map((a) => `${a.label} (${a.does})`).join("\n");
        Alert.alert(
          t`Let this page offer these actions?`,
          `${t`It can run only these, with your connected apps, and each run still asks you first.`}\n\n${actions}`,
          buttons(t`Allow`),
          { cancelable: true, onDismiss: done(false) },
        );
        return;
      }
      const details = preview.details.map((d) => `${d.name}: ${d.value}`).join("\n");
      Alert.alert(
        preview.label,
        `${preview.does}${details ? `\n\n${details}` : ""}`,
        buttons(t`Run`),
        { cancelable: true, onDismiss: done(false) },
      );
    });

  return {
    /** Confirms, then runs, one action of the page; `report` is how its button follows along. */
    async run(
      page: { id: string; version: number },
      request: { id: string; values?: PageActionValues },
      signal: AbortSignal,
      report: Report,
    ) {
      if (busy.current) return;
      busy.current = true;
      const input = {
        pageId: page.id,
        version: page.version,
        actionId: request.id,
        values: request.values,
      };
      report("confirming");
      try {
        const ran = await runConfirmedPageAction({
          preview: () => rpc("pages/actionPreview", input, { signal }),
          allow: () =>
            rpc("pages/allowActions", { pageId: page.id, version: page.version }, { signal }),
          run: (confirmation) => rpc("pages/runAction", { ...input, confirmation }, { signal }),
          ask,
          onRunning: () => report("running"),
        });
        if (!ran?.pending && !signal.aborted) report(ran ? "done" : "idle");
      } catch (error) {
        if (!signal.aborted) report("failed", errorText(error, t`Could not run this action`));
      } finally {
        busy.current = false;
      }
    },
  };
}
