import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isIndefiniteSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { AlarmClockIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useThreadActions } from "../../hooks/useThreadActions";
import { getFormattingLocale } from "../../i18n/runtime";
import { useThreadShell } from "../../state/entities";
import { formatShortTimestamp } from "../../timestampFormat";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { pickSnoozePreset, resolveSnoozePresets } from "../Sidebar.snooze";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { composerFloatingLayerProps } from "./composerEventScope";

/** Snoozes the thread with the composer text as the message its wake sends. */
export function ComposerAlarmButton(props: {
  /** Null while the thread exists only as a local draft. */
  readonly threadRef: ScopedThreadRef | null;
  readonly disabledReason: string | null;
  /** The composer text at the moment of the pick. */
  readonly readText: () => string;
  /** Called with the text the alarm took, once the server has accepted it. */
  readonly onArmed: (text: string) => void;
}) {
  const { threadRef, disabledReason, readText, onArmed } = props;
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { snoozeThread } = useThreadActions();
  const thread = useThreadShell(threadRef);
  const [openRaw, setOpen] = useState(false);
  const reason =
    threadRef === null ? gt`Send a first message before setting an alarm` : disabledReason;
  const open = openRaw && reason === null;
  const armed = thread?.snoozedUntil != null && thread.snoozeWakeMessage != null;
  const presets =
    open && threadRef !== null
      ? // oxlint-disable-next-line react/purity -- Presets are resolved only while the menu is open, so each opening reads a fresh time.
        resolveSnoozePresets(new Date(), timestampFormat, threadRef.environmentId, m).filter(
          (preset) => !isIndefiniteSnooze(preset.snoozedUntil),
        )
      : [];

  const arm = async (snoozedUntil: string) => {
    if (threadRef === null) return;
    const text = readText();
    const wakeMessage = text.trim();
    if (wakeMessage.length === 0) return;
    const result = await snoozeThread(threadRef, snoozedUntil, wakeMessage);
    if (result._tag === "Success") {
      onArmed(text);
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: m(
            msg`Alarm set for ${{
              time: formatShortTimestamp(snoozedUntil, timestampFormat, getFormattingLocale()),
            }}`,
          ),
        }),
      );
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Failed to set alarm")),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
        }),
      );
    }
  };

  const label = reason ?? (armed ? gt`Replace alarm` : gt`Set alarm`);
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Set alarm`}
                aria-disabled={reason !== null || undefined}
              />
            }
          />
        }
        label={label}
      >
        <AlarmClockIcon className={armed ? "text-warning-foreground" : undefined} />
      </SharedTooltipTrigger>
      <MenuPopup align="start" {...composerFloatingLayerProps}>
        {presets.map((preset) => (
          <MenuItem
            key={preset.id}
            onClick={() => {
              if (threadRef === null) return;
              const picked = pickSnoozePreset(
                presets,
                preset.id,
                timestampFormat,
                threadRef.environmentId,
                m,
              );
              if (picked) void arm(picked.snoozedUntil);
            }}
          >
            {preset.label}
            <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
          </MenuItem>
        ))}
        {presets.length > 0 ? <MenuSeparator /> : null}
        <MenuItem
          onClick={async () => {
            const choice = await requestCustomSnooze();
            if (choice) await arm(choice.snoozedUntil);
          }}
        >
          <T>Custom…</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** The armed alarm's text, shown above the editor while the thread sleeps. */
export function ComposerArmedAlarm(props: { readonly threadRef: ScopedThreadRef | null }) {
  const { threadRef } = props;
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { unsnoozeThread } = useThreadActions();
  const thread = useThreadShell(threadRef);
  const snoozedUntil = thread?.snoozedUntil ?? null;
  const message = snoozedUntil === null ? null : (thread?.snoozeWakeMessage ?? null);
  if (threadRef === null || snoozedUntil === null || message === null) return null;

  const cancel = async () => {
    const result = await unsnoozeThread(threadRef);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Failed to cancel alarm")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      }),
    );
  };

  return (
    <div className="flex items-start gap-2 px-3 pt-2.5 text-sm">
      <AlarmClockIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
      <div className="min-w-0 flex-1">
        <p className="text-muted-foreground text-xs">
          <T>
            Sends at{" "}
            <Var>{formatShortTimestamp(snoozedUntil, timestampFormat, getFormattingLocale())}</Var>
          </T>
        </p>
        <p className="line-clamp-4 whitespace-pre-wrap break-words">
          <span className="box-decoration-clone bg-linear-to-b from-transparent from-55% to-warning/20 to-55%">
            {message}
          </span>
        </p>
      </div>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Cancel alarm`}
            onClick={() => void cancel()}
          />
        }
        label={gt`Cancel alarm and wake thread`}
      >
        <XIcon />
      </SharedTooltipTrigger>
    </div>
  );
}
