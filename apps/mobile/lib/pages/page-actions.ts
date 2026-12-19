import { useLingui } from "@lingui/react/macro";
import type { PageRunReport } from "@rakazo/chat-ui/hooks";
import { runConfirmedPageAction } from "@rakazo/chat-ui/page-actions";
import type { PageActionPreview, PageActionValues } from "@rakazo/contracts";
import { useRef } from "react";
import { Alert } from "react-native";
import { rpc } from "../api/api";
import { errorText } from "../api/user-error";

export function usePageActions() {
  const { t } = useLingui();
  const busy = useRef(false);

  const ask = (kind: "allow" | "run", preview: PageActionPreview) =>
    new Promise<boolean>((resolve) => {
      const done = (yes: boolean) => () => resolve(yes);
      const allow = kind === "allow";
      const details = allow
        ? (preview.consent ?? []).map((a) => `${a.label} (${a.does})`)
        : preview.details.map((d) => `${d.name}: ${d.value}`);
      const description = allow
        ? t`It can run only these, with your connected apps, and each run still asks you first.`
        : preview.does;
      Alert.alert(
        allow ? t`Let this page offer these actions?` : preview.label,
        [description, details.join("\n")].filter(Boolean).join("\n\n"),
        [
          { text: t`Cancel`, style: "cancel", onPress: done(false) },
          { text: allow ? t`Allow` : t`Run`, onPress: done(true) },
        ],
        { cancelable: true, onDismiss: done(false) },
      );
    });

  return {
    async run(
      page: { id: string; version: number },
      request: { id: string; values?: PageActionValues },
      signal: AbortSignal,
      report: PageRunReport,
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
        report(ran ? "done" : "idle");
      } catch (error) {
        if (!signal.aborted) report("failed", errorText(error, t`Could not run this action`));
      } finally {
        busy.current = false;
      }
    },
  };
}
