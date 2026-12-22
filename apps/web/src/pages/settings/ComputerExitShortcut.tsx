import { msg, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Kbd, KbdGroup, OptionSelect } from "@rakazo/ui-web";
import type { ComputerExitShortcut } from "../../lib/preferences/computer-exit-shortcut-pref";
import { COMPUTER_EXIT_SHORTCUTS } from "../../lib/preferences/computer-exit-shortcut-pref";
import { computerExitShortcutKeys } from "../shell/computers/computer-exit-shortcut";

function computerExitShortcutMessage(shortcut: ComputerExitShortcut, apple: boolean) {
  if (shortcut === "double_alt") {
    return apple ? msg`Double-tap Option` : msg`Double-tap Alt`;
  }
  if (shortcut === "double_ctrl") {
    return msg`Double-tap Control`;
  }
  return msg`Shift+Escape`;
}

export function computerExitShortcutLabel(shortcut: ComputerExitShortcut, apple: boolean): string {
  return t(computerExitShortcutMessage(shortcut, apple));
}

export function ComputerExitShortcutKeys({
  shortcut,
  apple,
}: {
  shortcut: ComputerExitShortcut;
  apple: boolean;
}) {
  const [first, second] = computerExitShortcutKeys(shortcut, apple);
  return (
    <KbdGroup dir="ltr">
      <Kbd>{first}</Kbd>
      <Kbd>{second}</Kbd>
    </KbdGroup>
  );
}

export function ComputerExitShortcutPicker({
  id,
  apple,
  value,
  onChange,
}: {
  id: string;
  apple: boolean;
  value: ComputerExitShortcut;
  onChange: (value: ComputerExitShortcut) => void;
}) {
  const { i18n } = useLingui();
  const options = COMPUTER_EXIT_SHORTCUTS.map((shortcut) => {
    const descriptor = computerExitShortcutMessage(shortcut, apple);
    return {
      value: shortcut,
      label: i18n.locale ? i18n._(descriptor) : (descriptor.message ?? ""),
    };
  });
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <span aria-hidden="true">
        <ComputerExitShortcutKeys shortcut={value} apple={apple} />
      </span>
      <OptionSelect
        id={id}
        aria-labelledby={`${id}-label`}
        className="w-56 max-w-full"
        data-testid="computer-exit-shortcut-select"
        value={value}
        options={options}
        onValueChange={onChange}
      />
    </div>
  );
}
