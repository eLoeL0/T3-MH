// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import type {
  CoordinatorNotes,
  CoordinatorNotesChange,
  CoordinatorStrictNote,
} from "@t3tools/contracts/coordinatorNotes";
import { HandIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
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

const PER_DAY = [10, 30, 60, 100];

function ChecksADay(props: {
  readonly perDay: number;
  readonly disabled: boolean;
  readonly onChoose: (perDay: number) => void;
}) {
  const { perDay } = props;
  const choices = [...new Set([...PER_DAY, perDay])].sort((a, b) => a - b);
  return (
    <li className="flex items-center gap-1.5 text-sm">
      At most
      <Select
        value={String(perDay)}
        disabled={props.disabled}
        onValueChange={(value) => {
          if (value !== null) props.onChoose(Number(value));
        }}
      >
        <SelectTrigger size="xs" className="w-16 min-w-0" aria-label="Checks a day">
          <SelectValue />
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {choices.map((count) => (
            <SelectItem key={count} value={String(count)}>
              {count}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      checks a day
    </li>
  );
}

const NEWEST = 10;
const WOULD: Record<CoordinatorStrictNote["would"], string> = {
  allow: "It would allow this after an hour without you.",
  rewrite: "It would send this back for a simpler command.",
  ask: "It would leave this to you.",
};
const DID: Record<NonNullable<CoordinatorStrictNote["user"]>, string> = {
  allowed: "You allowed it.",
  refused: "You refused it.",
};

/** What the strict check would have done with the permissions, beside what the user did. */
function StrictTrial({ strict }: { readonly strict: CoordinatorNotes["strict"] }) {
  const [isOpen, setOpen] = useState(false);
  const count = (would: CoordinatorStrictNote["would"]) =>
    strict.filter((note) => note.would === would).length;
  const mistakes = strict.filter(({ would, user }) => would === "allow" && user === "refused");
  return (
    <BubbleSection title="Trial: strict check of permissions">
      <div className="flex flex-col gap-1.5 text-sm text-pretty text-muted-foreground">
        {mistakes.length === 0 ? null : (
          <p className="font-medium text-warning-foreground">
            You refused {mistakes.length} that it would allow.
          </p>
        )}
        <p>It only writes this down. It allows nothing.</p>
        <p>
          It saw {strict.length}. After an hour without you, it would allow {count("allow")}. It
          would send {count("rewrite")} back for a simpler command, and leave {count("ask")} to you.
        </p>
        <div className="-ml-2">
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={isOpen}
            onClick={() => setOpen(!isOpen)}
          >
            {isOpen ? "Hide them" : `Show the newest ${Math.min(NEWEST, strict.length)}`}
          </Button>
        </div>
        {isOpen ? (
          <ul>
            {strict.slice(0, NEWEST).map(({ id, what, would, why, user }) => (
              <li key={id} className="border-t border-border/70 py-2 break-words first:border-t-0">
                <p className="text-foreground">{what}</p>
                <p className="text-xs">
                  {WOULD[would]} {user === null ? "You have not answered yet." : DID[user]}
                </p>
                <p className="text-xs">{why}</p>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </BubbleSection>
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
            name="Decide the small things"
            means="It decides what stays inside your task and can be undone. You find each one under Decided."
            isOn={notes.reads && notes.answers}
            disabled={!mayEdit || !notes.reads}
            onSwitch={(answers) => void change({ type: "switch", answers })}
          />
          <RuleSwitch
            name="Check finished work"
            means="A second agent tests the result and sends faults back, three rounds at most."
            isOn={notes.checking.on}
            disabled={!mayEdit}
            onSwitch={(checks) => void change({ type: "switch", checks })}
          />
          {notes.checking.on ? (
            <ChecksADay
              perDay={notes.checking.perDay}
              disabled={!mayEdit}
              onChoose={(perDay) => void change({ type: "check-limit", perDay })}
            />
          ) : null}
        </ul>
      </BubbleSection>
      {notes.strict.length === 0 ? null : <StrictTrial strict={notes.strict} />}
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
