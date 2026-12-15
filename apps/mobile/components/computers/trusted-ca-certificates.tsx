import { useLingui } from "@lingui/react/macro";
import type { TrustedCaCertificate } from "@rakazo/contracts";
import { Alert } from "react-native";
import { errorText } from "../../lib/api/user-error";
import {
  pickTrustedCaCertificate,
  trustedCaCertificatesRead,
} from "../../lib/computers/trusted-ca-certificates";
import { useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";

/**
 * Certificate authorities the account's own cloud computers and remote connectors trust besides
 * the usual ones, for a company proxy or internal sites.
 */
export function TrustedCaCertificatesGroup() {
  const { t, i18n } = useLingui();
  const read = trustedCaCertificatesRead();
  const certificates = useScreenQuery(read).data;
  const adding = useSave({
    target: ACCOUNT_SETTINGS,
    stale: [read.queryKey],
    save: (certificate: string, send) => send("trustedCaCertificates/add", { certificate }),
    onFailed: (error) =>
      Alert.alert(t`Could not add the certificate`, errorText(error, t`Try again`)),
  });
  const removal = useSave({
    target: ACCOUNT_SETTINGS,
    stale: [read.queryKey],
    save: (certificate: TrustedCaCertificate, send) =>
      send("trustedCaCertificates/remove", { id: certificate.id }),
    onFailed: (error) => Alert.alert(t`Could not remove`, errorText(error, t`Try again`)),
  });
  if (!certificates) return null;

  async function add() {
    if (adding.pending) return;
    try {
      const certificate = await pickTrustedCaCertificate();
      if (certificate) adding.run(certificate);
    } catch (error) {
      Alert.alert(t`Could not add the certificate`, errorText(error, t`Try again`));
    }
  }

  function confirmRemove(certificate: TrustedCaCertificate) {
    if (removal.pending) return;
    Alert.alert(
      t`Remove ${certificate.name}?`,
      t`Your cloud computers and connectors will stop trusting sites it signed`,
      [
        { text: t`Cancel`, style: "cancel" },
        { text: t`Remove`, style: "destructive", onPress: () => removal.run(certificate) },
      ],
    );
  }

  return (
    <SettingsGroup
      label={t`Trusted CA certificates`}
      footer={t`Add a CA certificate, such as your company proxy's, and your cloud computers and connectors will trust the sites it signs.`}
    >
      {certificates.map((certificate) => {
        const expires = i18n.date(new Date(certificate.expiresAt), { dateStyle: "medium" });
        return (
          <SettingsRow
            key={certificate.id}
            accessibilityRole="button"
            accessibilityLabel={t`Remove ${certificate.name}`}
            disabled={removal.pending}
            onPress={() => confirmRemove(certificate)}
            title={certificate.name}
            detail={t`Expires ${expires}`}
          />
        );
      })}
      <SettingsRow
        accessibilityRole="button"
        disabled={adding.pending}
        onPress={() => void add()}
        title={adding.pending ? t`Adding…` : t`Add certificate`}
        tinted
      />
    </SettingsGroup>
  );
}
