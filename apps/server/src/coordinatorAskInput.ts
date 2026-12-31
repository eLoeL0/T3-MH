import { isCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import {
  isListedThreadLineage,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import type { AskAnswer, SessionAsk } from "@t3tools/shared/coordinatorAsk";
import { parseAgentReport, stripInlineMarkdown } from "@t3tools/shared/inbox";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { stripReplyTags } from "@t3tools/shared/replyTags";
import * as DateTime from "effect/DateTime";

import { isUsersWord, usersText } from "./pushLock.ts";

const LAST_WORDS = 11;
const QUESTION_LINE = /\?[)\]"'”’»*_]*$/;
const PICTURE = /!\[[^\]\n]*\]\(<?(\/[^>\n]+?\.(?:png|jpe?g|gif|webp|avif|svg))>?\)/gi;

/** What a session waits for. The id is its request, or the run whose last message asks. */
export interface OpenAsk {
  readonly askId: string;
  readonly kind: SessionAsk["kind"];
}

/** A session that the coordinator has nothing to do with, whatever it asks. */
export const isOutOfReach = (shell: OrchestrationV2ThreadShell) =>
  isCoordinatorThreadId(shell.id) ||
  !isListedThreadLineage(shell.lineage) ||
  shell.archivedAt !== null ||
  shell.deletedAt !== null ||
  shell.settledOverride === "settled";

const isNewerThan = (at: DateTime.Utc | null | undefined, held: DateTime.Utc | null) =>
  at != null && (held === null || DateTime.isGreaterThan(at, held));

/** The user put it away, until a time or until it has something new to say. */
export const isPutAway = (shell: OrchestrationV2ThreadShell, now: DateTime.Utc) => {
  const { pendingRuntimeRequest: request, latestReport: report } = shell;
  return (
    (shell.snoozedUntil != null &&
      DateTime.isGreaterThan(shell.snoozedUntil, now) &&
      !isNewerThan(request?.createdAt, shell.snoozedAt ?? null)) ||
    (shell.ignoredAt != null && !isNewerThan(request?.createdAt ?? report?.at, shell.ignoredAt))
  );
};

/** Its turn ended by itself, and nothing that it started still runs. */
export const standsStill = (shell: OrchestrationV2ThreadShell) =>
  (shell.activityRunStatus ?? shell.status) === "completed" &&
  shell.latestRunId !== null &&
  shell.activeRunId === null &&
  shell.latestRunPermissionDenied !== true &&
  (shell.pendingGuestMessageCount ?? 0) === 0 &&
  !(shell.interactionMode === "plan" && shell.hasActionableProposedPlan) &&
  !backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []);

/** The rule of the map in the web client (`mapMood.ts`), on the server's own summary. */
export function openAskOf(shell: OrchestrationV2ThreadShell, now: DateTime.Utc): OpenAsk | null {
  if (isOutOfReach(shell) || isPutAway(shell, now)) return null;
  const { pendingRuntimeRequest: request, latestReport: report } = shell;
  if (request !== null) {
    if (
      request.userOnly === true ||
      request.kind === "auth_refresh" ||
      request.kind === "dynamic_tool_call"
    ) {
      return null;
    }
    return { askId: request.id, kind: request.kind === "user_input" ? "question" : "permission" };
  }
  // A run that the user stopped can end with a question too, and an answer would start it again.
  return shell.latestRunId !== null &&
    standsStill(shell) &&
    (report?.asksUser === true || shell.awaitsUser === true)
    ? { askId: shell.latestRunId, kind: "report" }
    : null;
}

export const plainWords = (message: OrchestrationV2ConversationMessage) =>
  replaceComposerContextReferences(usersText(message), () => "").trim();

/** What the user wants from a session: their own words, and what they had the coordinator send. */
export const isOrder = (message: OrchestrationV2ConversationMessage) =>
  isUsersWord(message) ||
  (message.senderThreadId !== undefined &&
    isCoordinatorThreadId(message.senderThreadId) &&
    message.creationSource !== "server");

/** The user's own words, oldest first: the task, which came first, and the latest ones. */
export function userWordsIn(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  counts = isUsersWord,
) {
  const own = messages.filter(counts);
  const words = own.map(plainWords).filter((text) => text !== "");
  return {
    words: words.length <= LAST_WORDS + 1 ? words : [words[0]!, ...words.slice(-LAST_WORDS)],
    last: own.at(-1),
  };
}

/**
 * The question of a report. It needs the raw message: the user's card counts the options before it
 * drops any tag, and what the message folds away is no option there.
 */
export function reportQuestion(markdown: string): SessionAsk["questions"][number] {
  const { ask, headline, options } = parseAgentReport(markdown);
  const lastQuestion = stripReplyTags(markdown)
    .split("\n")
    .findLast((line) => QUESTION_LINE.test(line.trim()));
  return {
    id: null,
    text: ask?.question ?? headline ?? stripInlineMarkdown(lastQuestion ?? ""),
    options: options.map(({ text, cost }) => ({
      label: stripInlineMarkdown(stripReplyTags(text)),
      description: stripReplyTags(cost ?? ""),
    })),
    multiSelect: false,
  };
}

export const picturesIn = (markdown: string) =>
  Array.from(markdown.matchAll(PICTURE), ([, path]) => path!);

/** The answers of a form as a client sends them. */
export const formAnswers = (
  questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
  { answers }: AskAnswer,
): Record<string, string | ReadonlyArray<string>> =>
  Object.fromEntries(
    questions.map((question) => {
      const chosen = answers.find(({ questionId }) => questionId === question.id)?.options ?? [];
      const values = chosen.flatMap((number) => {
        const option = question.options[number - 1];
        return option === undefined ? [] : [option.value ?? option.label];
      });
      return [question.id, question.multiSelect === true ? values : (values[0] ?? "")];
    }),
  );
