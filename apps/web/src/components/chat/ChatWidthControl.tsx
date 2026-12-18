import type { ChatWidth } from "@t3tools/contracts/settings";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { UnfoldHorizontalIcon } from "lucide-react";
import type { CSSProperties } from "react";

import { cn } from "~/lib/utils";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";

/** Matches `--chat-content-max-width` for each preset in index.css. */
const PRESET_REM = { comfortable: 46, wide: 72 } as const;
/** Ten snap points in rem; `null` is full width. */
const SNAPS = [
  40,
  PRESET_REM.comfortable,
  52,
  60,
  PRESET_REM.wide,
  84,
  96,
  108,
  120,
  null,
] as const;
const FULL_INDEX = SNAPS.length - 1;

const PRESETS = [
  { width: "comfortable", index: SNAPS.indexOf(PRESET_REM.comfortable) },
  { width: "wide", index: SNAPS.indexOf(PRESET_REM.wide) },
  { width: "full", index: FULL_INDEX },
] as const satisfies readonly { width: ChatWidth; index: number }[];

const CHAT_WIDTH_LABELS: Record<ChatWidth, string | Msg> = {
  comfortable: msg("Comfortable"),
  wide: msg("Wide"),
  full: msg({ context: "chat width" })`Full`,
};

function nearestSnapIndex(rem: number) {
  let best = 0;
  for (let index = 1; index < FULL_INDEX; index++) {
    if (Math.abs(SNAPS[index]! - rem) < Math.abs(SNAPS[best]! - rem)) best = index;
  }
  return best;
}

function setSnap(index: number) {
  const rem = SNAPS[index];
  if (rem === undefined) return;
  const preset = PRESETS.find((entry) => entry.index === index);
  void updateClientSettings(
    preset
      ? { chatWidth: preset.width, chatWidthRem: null }
      : { chatWidth: rem! >= PRESET_REM.wide ? "wide" : "comfortable", chatWidthRem: rem },
  );
}

export function ChatWidthControl() {
  const gt = useGT();
  const m = useMessages();
  const chatWidth = useClientSettings((settings) => settings.chatWidth);
  const chatWidthRem = useClientSettings((settings) => settings.chatWidthRem);
  const index =
    chatWidth === "full" ? FULL_INDEX : nearestSnapIndex(chatWidthRem ?? PRESET_REM[chatWidth]);
  const preset = chatWidthRem === null ? chatWidth : null;
  const valueLabel = preset ? m(CHAT_WIDTH_LABELS[preset]) : `${SNAPS[index]! * 16} px`;
  const ratio = index / FULL_INDEX;
  const sliderStyle = {
    "--settings-slider-progress": `${ratio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
  } as CSSProperties;

  return (
    <Popover>
      <SharedTooltipTrigger
        render={<span className="flex shrink-0" />}
        label={gt`Chat width`}
        side="bottom"
      >
        <PopoverTrigger
          render={
            <Toggle
              className="shrink-0 [-webkit-app-region:no-drag]"
              aria-label={gt`Chat width`}
              variant="ghost"
              size="sm"
            />
          }
        >
          <UnfoldHorizontalIcon className="size-4" />
        </PopoverTrigger>
      </SharedTooltipTrigger>
      <PopoverPopup align="end" className="w-72">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-foreground">{gt`Chat width`}</span>
            <output className="tabular-nums text-muted-foreground" htmlFor="chat-width-slider">
              {valueLabel}
            </output>
          </div>
          <input
            aria-label={gt`Chat width`}
            aria-valuetext={valueLabel}
            className="settings-slider w-full"
            id="chat-width-slider"
            max={FULL_INDEX}
            min={0}
            onChange={(event) => {
              const next = Number(event.currentTarget.value);
              if (next !== index) setSnap(next);
            }}
            step={1}
            style={sliderStyle}
            type="range"
            value={index}
          />
          <div aria-hidden className="-mt-1 flex justify-between px-1.5">
            {SNAPS.map((rem, snapIndex) => (
              <span
                key={rem ?? "full"}
                className={cn(
                  "h-1.5 w-px rounded-full",
                  snapIndex <= index ? "bg-primary" : "bg-muted-foreground/40",
                )}
              />
            ))}
          </div>
          <div className="flex justify-between text-2xs text-muted-foreground">
            {PRESETS.map((entry) => (
              <button
                key={entry.width}
                type="button"
                className={entry.width === preset ? "text-foreground" : "hover:text-foreground"}
                onClick={() => setSnap(entry.index)}
              >
                {m(CHAT_WIDTH_LABELS[entry.width])}
              </button>
            ))}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
