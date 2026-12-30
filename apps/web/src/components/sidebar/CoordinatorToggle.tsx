// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useAtomValue } from "@effect/atom-react";
import { NetworkIcon } from "lucide-react";

import { shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useCoordinatorQuestionCount } from "../coordinator/useCoordinatorQuestionCount";
import { Toggle } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** The second row of the view switch, over its full width. */
export function CoordinatorToggle() {
  const count = useCoordinatorQuestionCount();
  const shortcutLabel = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "coordinator.open",
  );
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Toggle value="coordinator" aria-label="Coordinator" className="basis-full" />}
      >
        <NetworkIcon />
        Coordinator
        {count > 0 ? (
          <span
            aria-label={count === 1 ? "1 question" : `${count} questions`}
            className="text-warning-foreground tabular-nums"
          >
            {count}
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {shortcutLabel ? `Open Coordinator (${shortcutLabel})` : "Open Coordinator"}
      </TooltipPopup>
    </Tooltip>
  );
}
