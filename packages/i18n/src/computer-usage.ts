import { i18n } from "@lingui/core";
import { ph, t } from "@lingui/core/macro";
import type {
  BillingStatus,
  ComputerBrowser,
  ComputerMode,
  ComputerSize,
  ComputerUpdate,
  RpcOutput,
} from "@rakazo/contracts";
import {
  AWAKE_HOURS,
  COMPUTER_SETUP_SCRIPT_MAX_LENGTH,
  COMPUTER_SIZE_SPECS,
  computerSizeUsageRate,
} from "@rakazo/contracts";
import { computerUpdateNeedsAttention } from "@rakazo/core";
import { errorText } from "./user-error.js";

export function computerUpdateLabels(): Record<ComputerUpdate["stage"], string> {
  return {
    preparing: t`Getting ready`,
    saving: t`Saving your workspace`,
    recreating: t`Recreating the computer`,
    restoring: t`Restoring your workspace`,
    reconnecting: t`Reconnecting`,
  };
}

export function computerUpdateTitle(update: ComputerUpdate) {
  const { name, mode, action } = update;
  if (computerUpdateNeedsAttention(update))
    return action === "recover" ? t`Recovery failed` : t`Update failed`;
  if (action === "recover")
    return mode === "team" ? t`Recovering Team Computer` : t`Recovering ${name}’s Computer`;
  return mode === "team" ? t`Updating Team Computer` : t`Updating ${name}’s Computer`;
}

export function computerRecoveryMessage(update: ComputerUpdate) {
  return update.status === "interrupted"
    ? t`Recovery is unavailable until the previous operation has stopped.`
    : t`Recovery restores the last saved workspace. Unsaved work may be lost.`;
}

export function tierComputerDescription(offer: NonNullable<BillingStatus["byokTiers"]>[number]) {
  const { vcpus, memoryGb } = COMPUTER_SIZE_SPECS[offer.computerSize];
  const hours = offer.computerHours;
  return offer.computerSizeChoice
    ? t`Up to ${vcpus} vCPU and ${memoryGb} GB, ${hours} Standard computer hours a month`
    : t`${vcpus} vCPU, ${memoryGb} GB, ${hours} computer hours a month`;
}

export function tierComputerSummary(offer: NonNullable<BillingStatus["byokTiers"]>[number]) {
  if (!offer.computerSizeChoice) return tierComputerDescription(offer);
  const hours = new Intl.NumberFormat(i18n.locale || "en").format(offer.computerHours);
  if (offer.computerSize === "standard") return t`${hours} bot computer hours/month`;
  const size = offer.computerSize === "large" ? t`Large` : t`Extra large`;
  return t`${hours} bot computer hours/month at Standard size · Up to ${size}`;
}

/** Short computer size label for plan cards and tier pickers. */
export function tierComputerLabel(size: ComputerSize): string {
  switch (size) {
    case "standard":
      return t`Standard computer`;
    case "large":
      return t`Large computer`;
    case "xlarge":
      return t`XL computer`;
  }
}

/** The size's name with how many times faster than Standard it uses computer hours. */
export function computerSizeLabel(size: ComputerSize): string {
  const rate = computerSizeUsageRate(size);
  switch (size) {
    case "standard":
      return t`Standard`;
    case "large":
      return t`Large (uses ${rate}× hours)`;
    case "xlarge":
      return t`Extra large (uses ${rate}× hours)`;
  }
}

/** A Space's Team Computer, or a private computer by the bot it belongs to. */
export function computerName(computer: { scope: "team" | "dedicated"; botName: string | null }) {
  return computer.scope === "team"
    ? i18n._({ id: "ZrvL3B", message: "Team Computer" })
    : (computer.botName ?? i18n._({ id: "vNFOXs", message: "Private Computer" }));
}

/** The computer a bot works on: its own, or the Space's Team Computer. */
export function computerLabel(mode: ComputerMode | undefined, name: string) {
  return mode === "dedicated" ? t`${name}’s computer` : t`Team Computer`;
}

type UsageRead = {
  isError: boolean;
  data?: {
    computers: Array<{
      id: string;
      scope: "team" | "dedicated";
      botName: string | null;
      hours: number;
    }>;
    otherHours: number;
  };
};

// Keep the macro-generated catalog IDs when translating from shared code.
export function computerUsageDetails({ data, isError }: UsageRead, locale: string) {
  if (isError) {
    return {
      rows: [],
      message: i18n._({
        id: "q3CARk",
        message: "Could not load computer hours",
      }),
    };
  }
  if (!data) return { rows: [], message: i18n._({ id: "Pwqkdw", message: "Loading…" }) };

  const hours = new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "hour",
    maximumFractionDigits: 1,
  });
  const rows = data.computers.map((computer) => ({
    id: computer.id,
    label: computerName(computer),
    hours: hours.format(computer.hours),
  }));
  if (data.otherHours > 0) {
    rows.push({
      id: "other",
      label: i18n._({ id: "AF1-_j", message: "Other computers" }),
      hours: hours.format(data.otherHours),
    });
  }
  return {
    rows,
    message: rows.length ? null : i18n._({ id: "AoKGLY", message: "No computer hours used yet" }),
  };
}

/** A missing selection always means the browser shipped with the computer. */
export function computerBrowserPicker(
  setting: NonNullable<RpcOutput<"spaceSettings/browser">>,
  change: {
    pending: boolean;
    input?: ComputerBrowser | null;
    run: (browser: ComputerBrowser | null) => unknown;
  },
) {
  const current = (change.pending ? change.input : setting.current) ?? "default";
  const choices = [
    { key: "default", label: t`Default` },
    ...setting.choices.map(({ id, name, experimental }) => ({
      key: id,
      label: experimental ? t`${name} (experimental)` : name,
    })),
  ];
  return {
    current,
    choices,
    label: t`Computer browser`,
    detail: t`Changes apply the next time the computer starts. Optional browsers download on first use and have separate sign-ins.`,
    onChange(key: string) {
      const next =
        key === "default" ? null : setting.choices.find((choice) => choice.id === key)?.id;
      if (!change.pending && next !== undefined && next !== setting.current) change.run(next);
    },
  };
}

export function setupScriptText() {
  return {
    label: t`Setup script`,
    detail: t`Runs on every bot computer each time it starts, except for bots set to Private per member. Bots can read it, so leave out passwords and keys. Some computers, like Docker ones, have no root, so apt install fails there. Log: /tmp/rakazo-setup-script.log`,
  };
}

export function setupScriptSaveError(error: unknown, script: string) {
  if (script.length > COMPUTER_SETUP_SCRIPT_MAX_LENGTH) {
    const max = new Intl.NumberFormat(i18n.locale || "en").format(COMPUTER_SETUP_SCRIPT_MAX_LENGTH);
    return t`Setup script must be ${ph({ max })} characters or fewer`;
  }
  const reason = errorText(error, "");
  return reason
    ? t`Could not save setup script. ${ph({ reason })}`
    : t`Could not save setup script`;
}

export function awakeChoices(until: string | null) {
  const time =
    until &&
    new Intl.DateTimeFormat(i18n.locale || "en", {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(until));
  return {
    label: t`Keep computer awake`,
    detail: t`Uses computer hours while idle.`,
    current: time ? t`Until ${time}` : t`Automatic sleep`,
    options: AWAKE_HOURS.map((hours) => ({
      hours,
      value: String(hours),
      label: hours === 0 ? t`Automatic sleep` : hours === 1 ? t`1 hour` : t`${hours} hours`,
    })),
  };
}
