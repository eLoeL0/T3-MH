// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import type { CoordinatorNotes, CoordinatorNotesChange } from "@t3tools/contracts/coordinatorNotes";
import { HandIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { BubbleSection } from "./coordinatorButtons";

const LONGEST_RULE = 300;
const WAITS_FOR_YOU = [
  "Permissions",
  "Money and prices",
  "Messages to people",
  "Deleting something",
  "Changes to live data",
  "Pushing to dev or production",
  "Taste: how something looks or sounds",
  "Passwords and access",
  "Questions about the law",
];

function RuleSwitch(props: {
  readonly name: string;
  readonly means: string;
  readonly isOn: boolean;
  readonly disabled: boolean;
  readonly onSwitch: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <li className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="text-sm">
          {props.name}
        </label>
        <p id={`${id}-means`} className="text-xs text-pretty text-muted-foreground">
          {props.means}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-means`}
        checked={props.isOn}
        disabled={props.disabled}
        onCheckedChange={props.onSwitch}
      />
    </li>
  );
}

/** What the coordinator may do alone, and what the user told it. */
export function CoordinatorRules(props: {
  readonly notes: CoordinatorNotes;
  readonly mayEdit: boolean;
  readonly change: (change: CoordinatorNotesChange) => Promise<boolean>;
}) {
  const { notes, mayEdit, change } = props;
  const [text, setText] = useState("");
  const nowMs = Date.parse(`${useNowMinute()}Z`);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const add = async () => {
    const rule = text.trim();
    if (rule === "") return;
    setText("");
    // The words come back, unless the user writes the next rule already.
    if (!(await change({ type: "rule-add", text: rule }))) setText((now) => now || rule);
  };
  return (
    // The rows of the other view decide how wide the bubble is, and this one wraps into it.
    <div className="flex w-0 min-w-full flex-col gap-5">
      <BubbleSection title="What it does alone">
        <ul className="grid gap-3">
          <RuleSwitch
            name="Put questions into plain words"
            means="It reads what a session on the map asks, and writes it short and clear for you."
            isOn={notes.reads}
            disabled={!mayEdit}
            onSwitch={(reads) => void change({ type: "switch", reads })}
          />
          <RuleSwitch
            name="Answer the clear ones"
            means="When your own words already say the answer, it answers for you. You find each one under Decided."
            isOn={notes.reads && notes.answers}
            disabled={!mayEdit || !notes.reads}
            onSwitch={(answers) => void change({ type: "switch", answers })}
          />
        </ul>
      </BubbleSection>
      <BubbleSection title="Always waits for you">
        <ul className="grid gap-1.5 text-sm text-foreground/85">
          {WAITS_FOR_YOU.map((what) => (
            <li key={what} className="flex gap-2 text-pretty">
              <HandIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              {what}
            </li>
          ))}
        </ul>
      </BubbleSection>
      <BubbleSection title="What you told it">
        <ul>
          {notes.rules.map(({ id, text: rule, at, off }) => (
            <li
              key={id}
              className="flex items-start gap-3 border-t border-border/70 py-2 first:border-t-0 first:pt-0"
            >
              <div className="min-w-0 flex-1">
                <p
                  className={cn(
                    "text-sm text-pretty break-words",
                    off && "text-muted-foreground line-through",
                  )}
                >
                  {rule}
                </p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {off ? "Not used any more" : formatDayAwareTimestamp(at, timestampFormat, nowMs)}
                </p>
              </div>
              <Button
                size="xs"
                variant="ghost"
                aria-label={`${off ? "Use again" : "Forget"}: ${rule}`}
                disabled={!mayEdit}
                onClick={() => void change({ type: "rule-off", id, off: !off })}
              >
                {off ? "Use again" : "Forget"}
              </Button>
            </li>
          ))}
        </ul>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
          className="mt-1 flex items-center gap-1.5"
        >
          <span className="min-w-0 flex-1">
            <Input
              size="sm"
              value={text}
              maxLength={LONGEST_RULE}
              disabled={!mayEdit}
              onChange={(event) => setText(event.target.value)}
              placeholder="Write a new rule"
              aria-label="A new rule"
            />
          </span>
          <Button
            size="sm"
            variant="outline"
            type="submit"
            disabled={!mayEdit || text.trim() === ""}
          >
            Add
          </Button>
        </form>
      </BubbleSection>
      {notes.notes.length === 0 ? null : (
        <BubbleSection title="It keeps in mind">
          <ul className="grid gap-1.5">
            {notes.notes.map(({ id, text: note }) => (
              <li key={id} className="flex items-start gap-3 text-sm">
                <p className="min-w-0 flex-1 text-pretty break-words text-foreground/85">{note}</p>
                <SharedTooltipTrigger
                  label="Remove"
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={`Remove: ${note}`}
                      disabled={!mayEdit}
                      onClick={() => void change({ type: "note-remove", id })}
                    />
                  }
                >
                  <XIcon />
                </SharedTooltipTrigger>
              </li>
            ))}
          </ul>
        </BubbleSection>
      )}
    </div>
  );
}
