import { t } from "@lingui/core/macro";
import type { OrganizationPolicy } from "@rakazo/contracts";

export function organizationPolicyRows(
  policy: OrganizationPolicy,
  allowedDomains?: readonly string[],
) {
  const labels: Record<keyof OrganizationPolicy, string> = {
    allowGuests: t`Allow new guests`,
    allowPersonalMcp: t`Allow personal MCP servers`,
    allowCustomApis: t`Allow custom API connections`,
    allowPersonalPlugins: t`Allow personal plugins`,
    allowPersonalModels: t`Allow personal model connections`,
    allowNeverAsk: t`Allow Never ask mode`,
    allowPermanentApprovals: t`Allow permanent approvals`,
    restrictConnectorDomains: t`Limit connected accounts to allowed domains`,
  };
  const noAllowedDomains = allowedDomains !== undefined && allowedDomains.length === 0;
  return (Object.keys(labels) as (keyof OrganizationPolicy)[])
    .filter((key) => typeof policy[key] === "boolean")
    .map((key) => {
      const allowed = policy[key];
      if (key === "restrictConnectorDomains" && noAllowedDomains) {
        return {
          key,
          label: labels[key],
          allowed,
          disabled: !allowed,
          description: allowed
            ? t`No allowed domains are set, so all accounts are currently allowed.`
            : t`Add allowed domains in Members first.`,
        };
      }
      return {
        key,
        label: labels[key],
        allowed,
        disabled: false,
        description:
          key === "restrictConnectorDomains"
            ? t`Applies when the provider reports an account email address.`
            : undefined,
      };
    });
}
