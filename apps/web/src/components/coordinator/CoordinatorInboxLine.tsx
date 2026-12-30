// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useNavigate } from "@tanstack/react-router";

import { Button } from "../ui/button";
import { useCoordinatorQuestionCount } from "./useCoordinatorQuestionCount";

/** Ends the Inbox's Needs you: the questions that the map holds instead. */
export function CoordinatorInboxLine() {
  const navigate = useNavigate();
  const count = useCoordinatorQuestionCount();
  if (count === 0) return null;
  return (
    <div className="flex shrink-0 items-center justify-center gap-2 px-4 pb-3 text-sm text-muted-foreground">
      <p>
        {count === 1
          ? "1 more question is with the coordinator."
          : `${count} more questions are with the coordinator.`}
      </p>
      <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/coordinator" })}>
        Go there
      </Button>
    </div>
  );
}
