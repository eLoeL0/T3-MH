import {
  MAX_CHAT_WIDTH_REM,
  MIN_CHAT_WIDTH_REM,
  type ChatWidth,
} from "@t3tools/contracts/settings";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { UnfoldHorizontalIcon } from "lucide-react";
import type { CSSProperties } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";

const STEP_REM = 2;
/** One step past the widest custom width means "full". */
const FULL_POSITION = MAX_CHAT_WIDTH_REM + STEP_REM;
/** Matches `--chat-content-max-width` for each preset in index.css. */
const PRESET_REM = { comfortable: 46, wide: 72 } as const;

const PRESETS = [
  { width: "comfortable", position: PRESET_REM.comfortable },
  { width: "wide", position: PRESET_REM.wide },
  { width: "full", position: FULL_POSITION },
] as const satisfies readonly { width: ChatWidth; position: number }[];

const CHAT_WIDTH_LABELS: Record<ChatWidth, string | Msg> = {
  comfortable: msg("Comfortable"),
  wide: msg("Wide"),
  full: msg({ context: "chat width" })`Full`,
};

function setPosition(position: number) {
  if (position >= FULL_POSITION) {
    void updateClientSettings({ chatWidth: "full", chatWidthRem: null });
    return;
  }
  const preset = PRESETS.find((entry) => entry.position === position);
  void updateClientSettings(
    preset
      ? { chatWidth: preset.width, chatWidthRem: null }
      : { chatWidth: position >= PRESET_REM.wide ? "wide" : "comfortable", chatWidthRem: position },
  );
}

export function ChatWidthControl() {
  const gt = useGT();
  const m = useMessages();
  const chatWidth = useClientSettings((settings) => settings.chatWidth);
  const chatWidthRem = useClientSettings((settings) => settings.chatWidthRem);
  const position = chatWidth === "full" ? FULL_POSITION : (chatWidthRem ?? PRESET_REM[chatWidth]);
  const preset = chatWidthRem === null ? chatWidth : null;
  const valueLabel = preset ? m(CHAT_WIDTH_LABELS[preset]) : `${position * 16} px`;
  const ratio = (position - MIN_CHAT_WIDTH_REM) / (FULL_POSITION - MIN_CHAT_WIDTH_REM);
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
            max={FULL_POSITION}
            min={MIN_CHAT_WIDTH_REM}
            onChange={(event) => setPosition(Number(event.currentTarget.value))}
            step={STEP_REM}
            style={sliderStyle}
            type="range"
            value={position}
          />
          <div className="flex justify-between text-2xs text-muted-foreground">
            {PRESETS.map((entry) => (
              <button
                key={entry.width}
                type="button"
                className={entry.width === preset ? "text-foreground" : "hover:text-foreground"}
                onClick={() => setPosition(entry.position)}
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
