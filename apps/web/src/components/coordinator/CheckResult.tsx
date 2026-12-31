// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CoordinatorCheck, CoordinatorFault } from "@t3tools/contracts/coordinatorNotes";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { CHECK_ROUNDS } from "@t3tools/shared/coordinatorCheck";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, CircleDashedIcon, ScanSearchIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { SessionPicture } from "./PlainQuestion";
import { useCoordinatorNotes } from "./useCoordinatorNotes";

export const countFaults = (faults: ReadonlyArray<CoordinatorFault>) =>
  `${faults.length} ${faults.length === 1 ? "fault" : "faults"}`;

export const stillFaults = ({ faults, round }: CoordinatorCheck) =>
  `Still ${countFaults(faults)} after ${round} ${round === 1 ? "round" : "rounds"}`;

interface Shown {
  readonly check: CoordinatorCheck;
  /** The session whose work it is. */
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | undefined;
}

function Lines({ lines }: { readonly lines: ReadonlyArray<string> }) {
  if (lines.length === 0) return null;
  return (
    <ul className="grid list-disc gap-1 pl-4 text-sm text-pretty break-words text-foreground/85 marker:text-muted-foreground">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

function Pictures({ check, threadRef, cwd }: Shown) {
  return check.pictures.map((path) => (
    <SessionPicture
      key={path}
      path={path}
      alt="What the checker saw"
      cwd={cwd}
      threadRef={threadRef}
    />
  ));
}

/** What the user must know before they decide about the faults that are left. */
export function CheckFaults(props: Shown) {
  return (
    <>
      <Lines lines={props.check.faults.map(({ what }) => what)} />
      <Pictures {...props} />
    </>
  );
}

function WatchIt(props: { readonly threadRef: ScopedThreadRef; readonly checkerId: ThreadId }) {
  const navigate = useNavigate();
  const checker = scopeThreadRef(props.threadRef.environmentId, props.checkerId);
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      onClick={() =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(checker) })
      }
    >
      Watch it
    </Button>
  );
}

function CheckAgain({ threadId }: { readonly threadId: ThreadId }) {
  const { mayEdit, change } = useCoordinatorNotes();
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={!mayEdit}
      onClick={() => void change({ type: "check-again", threadId })}
    >
      Check again
    </Button>
  );
}

/** The day's checks are used up. `says` is what stays unchecked because of that. */
export function NoChecksLeft({ says }: { readonly says: string }) {
  const { open, mayEdit, change } = useCoordinatorNotes();
  if (open === null) return null;
  const { perDay } = open.notes.checking;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
      <p className="min-w-0 flex-1 basis-48 text-pretty text-foreground/85">
        {says} {perDay === 1 ? "Today's 1 check is" : `Today's ${perDay} checks are`} used up.
      </p>
      <Button
        size="xs"
        variant="outline"
        disabled={!mayEdit}
        onClick={() => void change({ type: "check-more" })}
      >
        Check {perDay} more
      </Button>
    </div>
  );
}

function lookOf(check: CoordinatorCheck): {
  readonly Icon: typeof CheckIcon;
  readonly tint: string;
  readonly title: string;
} {
  const quiet = "text-muted-foreground";
  const warning = "text-warning-foreground";
  switch (check.state) {
    case "waiting":
      return { Icon: ScanSearchIcon, tint: quiet, title: "Waits for a free checker" };
    case "checking":
      return {
        Icon: ScanSearchIcon,
        tint: "text-foreground",
        title: `A checker looks at the result${check.round > 1 ? `. Round ${check.round} of ${CHECK_ROUNDS}.` : ""}`,
      };
    case "held":
      return { Icon: CircleDashedIcon, tint: quiet, title: "Not checked yet." };
    case "good":
      return {
        Icon: CheckIcon,
        tint: "text-success-foreground",
        title: check.summary || "No faults found",
      };
    case "faults":
      return {
        Icon: ScanSearchIcon,
        tint: warning,
        title: `The session mends ${countFaults(check.faults)}`,
      };
    case "stuck":
      return { Icon: TriangleAlertIcon, tint: warning, title: stillFaults(check) };
    case "unsure":
      return { Icon: CircleDashedIcon, tint: quiet, title: "Not checked" };
    case "accepted":
      return { Icon: ScanSearchIcon, tint: quiet, title: "You took it as it is" };
  }
}

/** What the checker does with the work of a session, or what it found. */
export function CheckResult(props: Shown) {
  const { check, threadRef } = props;
  const { Icon, tint, title } = lookOf(check);
  const content = (): ReactNode => {
    switch (check.state) {
      case "good":
        return (
          <>
            <Lines lines={check.proof} />
            <Pictures {...props} />
          </>
        );
      case "faults":
      case "stuck":
      case "accepted":
        return <CheckFaults {...props} />;
      case "unsure":
        return (
          <>
            {check.summary ? (
              <p className="text-pretty break-words text-foreground/85">{check.summary}</p>
            ) : null}
            <div>
              <CheckAgain threadId={check.threadId} />
            </div>
          </>
        );
      default:
        return null;
    }
  };
  return (
    <section aria-label="Check of the result" className="flex gap-2 text-sm">
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", tint)} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        {check.state === "held" ? (
          <NoChecksLeft says={title} />
        ) : (
          <div className="flex flex-wrap items-center gap-x-2">
            <p
              className={cn(
                "min-w-0 text-pretty break-words",
                check.state === "accepted" || check.state === "waiting"
                  ? "text-muted-foreground"
                  : "font-medium text-foreground",
              )}
            >
              {title}
            </p>
            {check.state === "checking" && check.checkerId !== null ? (
              <WatchIt threadRef={threadRef} checkerId={check.checkerId} />
            ) : null}
          </div>
        )}
        {content()}
      </div>
    </section>
  );
}
