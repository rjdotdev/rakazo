import { Trans, useLingui } from "@lingui/react/macro";
import type { TrustedCaCertificate } from "@rakazo/contracts";
import { TRUSTED_CA_FILE_MAX_BYTES, trustedCaFileText } from "@rakazo/core";
import { Button, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

/**
 * Certificate authorities the account's own cloud computers and remote connectors trust besides
 * the usual ones, for a company proxy or internal sites.
 */
export function TrustedCaCertificatesSettings() {
  return (
    <SpaceRpcProvider spaceId={null}>
      <TrustedCaCertificatesList />
    </SpaceRpcProvider>
  );
}

function TrustedCaCertificatesList() {
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries();
  const fileInput = useRef<HTMLInputElement>(null);
  const listKey = queries.trustedCaCertificates.list.queryKey();
  const certificates = useQuery(queries.trustedCaCertificates.list.queryOptions()).data;
  const adding = useSave({
    save: async (file: File, client) => {
      if (file.size > TRUSTED_CA_FILE_MAX_BYTES) {
        throw new Error(t`That file is too big to be a certificate.`);
      }
      const certificate = trustedCaFileText(new Uint8Array(await file.arrayBuffer()));
      return client.trustedCaCertificates.add({ certificate });
    },
    stale: [listKey],
    failed: t`Could not add the certificate`,
  });
  const removal = useSave({
    save: (id: string, client) => client.trustedCaCertificates.remove({ id }),
    stale: [listKey],
    failed: t`Could not remove the certificate`,
  });
  if (!certificates) return null;

  const expires = (certificate: TrustedCaCertificate) =>
    i18n.date(new Date(certificate.expiresAt), { dateStyle: "medium" });
  return (
    <SettingsGroup
      title={<Trans>Trusted CA certificates</Trans>}
      data-testid="trusted-ca-certificates"
      action={
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={adding.pending}
            aria-busy={adding.pending}
            onClick={() => fileInput.current?.click()}
          >
            {adding.pending ? <Spinner aria-hidden /> : null}
            <Trans>Add</Trans>
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept=".pem,.crt,.cer,.der,application/x-x509-ca-cert,application/x-pem-file"
            hidden
            data-testid="trusted-ca-certificate-file"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) adding.run(file);
            }}
          />
        </>
      }
    >
      {certificates.length === 0 ? (
        <SettingsRow
          label={<Trans>No certificates</Trans>}
          description={
            <Trans>
              Add a CA certificate, such as your company proxy's, and your cloud computers and
              connectors will trust the sites it signs.
            </Trans>
          }
        />
      ) : (
        certificates.map((certificate) => (
          <SettingsRow
            key={certificate.id}
            label={
              <span className="break-all" title={certificate.fingerprint}>
                {certificate.name}
              </span>
            }
            description={<Trans>Expires {expires(certificate)}</Trans>}
            control={
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                aria-label={t`Remove ${certificate.name}`}
                disabled={removal.pending}
                onClick={() => removal.run(certificate.id)}
              >
                <Trans>Remove</Trans>
              </Button>
            }
          />
        ))
      )}
    </SettingsGroup>
  );
}
