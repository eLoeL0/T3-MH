import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { pickSnoozePreset, resolveSnoozePresets } from "../Sidebar.snooze";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuShortcut } from "../ui/menu";

/** The times to snooze a thread until. `children` is the trigger. */
export function InboxLaterMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabledReason: string | null;
  readonly customLabel: ReactNode;
  readonly onSnooze: (snoozedUntil: string) => void;
  readonly children: ReactNode;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const open = props.open && props.disabledReason === null;
  const presets = open
    ? // oxlint-disable-next-line react/purity -- Presets are resolved only while the menu is open, so each opening reads a fresh time.
      resolveSnoozePresets(new Date(), timestampFormat, props.environmentId)
    : [];
  return (
    <Menu open={open} onOpenChange={props.onOpenChange}>
      {props.children}
      <MenuPopup align="start">
        {presets.map((preset) => (
          <MenuItem
            key={preset.id}
            onClick={() => {
              const picked = pickSnoozePreset(
                presets,
                preset.id,
                timestampFormat,
                props.environmentId,
              );
              if (picked) props.onSnooze(picked.snoozedUntil);
            }}
          >
            {preset.label}
            <MenuShortcut>{preset.whenLabel}</MenuShortcut>
          </MenuItem>
        ))}
        {presets.length > 0 ? <MenuSeparator /> : null}
        <MenuItem
          onClick={async () => {
            const choice = await requestCustomSnooze();
            if (choice) props.onSnooze(choice.snoozedUntil);
          }}
        >
          {props.customLabel}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
