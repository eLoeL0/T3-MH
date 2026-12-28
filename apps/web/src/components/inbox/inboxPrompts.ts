// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
export interface InboxPrompt {
  readonly id: string;
  readonly text: string;
  readonly createdAt: string;
  readonly label: string;
}

export interface InboxPromptHistory {
  /** Oldest first: the first prompt, then the most recent ones. */
  readonly prompts: ReadonlyArray<InboxPrompt>;
  /** Prompts between the first and the recent ones that are left out. */
  readonly skipped: number;
}

const RECENT_PROMPTS = 4;

function promptLabel(index: number, count: number): string {
  if (index === count - 1) return "Latest";
  if (index === 0) return "First prompt";
  const back = count - 1 - index;
  return back === 1 ? "1 prompt before" : `${back} prompts before`;
}

/** The thread's first prompt and its four most recent ones, oldest first. */
export function pickInboxPrompts(
  messages: ReadonlyArray<{
    readonly id: string;
    readonly role: string;
    readonly text: string;
    readonly createdAt: string;
    readonly workflowScript?: boolean | undefined;
  }>,
): InboxPromptHistory {
  const all = messages.filter(
    (message) =>
      message.role === "user" && message.workflowScript !== true && message.text.trim().length > 0,
  );
  const count = all.length;
  const keep = (index: number) => index === 0 || index >= count - RECENT_PROMPTS;
  const prompts = all.flatMap((message, index) =>
    keep(index)
      ? [
          {
            id: message.id,
            text: message.text,
            createdAt: message.createdAt,
            label: promptLabel(index, count),
          },
        ]
      : [],
  );
  return { prompts, skipped: count - prompts.length };
}
