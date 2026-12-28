// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { BellRingIcon } from "lucide-react";

import { useSessionAlarmStore } from "../sessionAlarmStore";
import { Button } from "./ui/button";

export function SessionAlarmBanner() {
  const ringing = useSessionAlarmStore((store) => store.ringing);
  const titles = Object.values(ringing);
  if (titles.length === 0) return null;
  return (
    <div
      role="alert"
      className="fixed inset-x-0 top-4 z-[100] mx-auto flex w-fit max-w-[min(32rem,calc(100vw-2rem))] items-center gap-3 rounded-xl border border-destructive bg-popover p-3 shadow-lg"
    >
      <BellRingIcon aria-hidden className="size-6 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-foreground">Alarm</div>
        <div className="truncate text-sm text-muted-foreground">{titles.join(", ")}</div>
      </div>
      <Button
        variant="destructive"
        size="lg"
        autoFocus
        onClick={() => useSessionAlarmStore.getState().stopAll()}
      >
        Stop alarm
      </Button>
    </div>
  );
}
