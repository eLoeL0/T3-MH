import type { ChatWidth } from "@t3tools/contracts/settings";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { UnfoldHorizontalIcon } from "lucide-react";
import type { CSSProperties } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";

const CHAT_WIDTHS = ["comfortable", "wide", "full"] as const satisfies readonly ChatWidth[];

const CHAT_WIDTH_LABELS: Record<ChatWidth, string | Msg> = {
  comfortable: msg("Comfortable"),
  wide: msg("Wide"),
  full: msg({ context: "chat width" })`Full`,
};

export function ChatWidthControl() {
  const gt = useGT();
  const m = useMessages();
  const chatWidth = useClientSettings((settings) => settings.chatWidth);
  const index = CHAT_WIDTHS.indexOf(chatWidth);
  const ratio = index / (CHAT_WIDTHS.length - 1);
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
      <PopoverPopup align="end" className="w-60">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-foreground">{gt`Chat width`}</span>
            <output className="text-muted-foreground" htmlFor="chat-width-slider">
              {m(CHAT_WIDTH_LABELS[chatWidth])}
            </output>
          </div>
          <input
            aria-label={gt`Chat width`}
            aria-valuetext={m(CHAT_WIDTH_LABELS[chatWidth])}
            className="settings-slider w-full"
            id="chat-width-slider"
            max={CHAT_WIDTHS.length - 1}
            min={0}
            onChange={(event) => {
              const next = CHAT_WIDTHS[Number(event.currentTarget.value)];
              if (next) void updateClientSettings({ chatWidth: next });
            }}
            step={1}
            style={sliderStyle}
            type="range"
            value={index}
          />
          <div className="flex justify-between text-2xs text-muted-foreground">
            {CHAT_WIDTHS.map((width) => (
              <button
                key={width}
                type="button"
                className={width === chatWidth ? "text-foreground" : "hover:text-foreground"}
                onClick={() => void updateClientSettings({ chatWidth: width })}
              >
                {m(CHAT_WIDTH_LABELS[width])}
              </button>
            ))}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
