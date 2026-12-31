// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type InboxRow, runFilesChanged } from "@t3tools/client-runtime/state/inbox";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { effectiveIgnored } from "@t3tools/client-runtime/state/thread-settled";
import {
  derivePendingThreadRequests,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { PlanId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderApprovalDecision,
  ProviderRequestKind,
} from "@t3tools/contracts/providerPolicy";
import {
  type AgentReportOption,
  inboxBriefMessage,
  inboxOptionReply,
  parseAgentReport,
} from "@t3tools/shared/inbox";
import * as DateTime from "effect/DateTime";
import { useState } from "react";

import { useThreadActions } from "../../hooks/useThreadActions";
import { newMessageId } from "../../lib/utils";
import { PLAN_IMPLEMENTATION_PROMPT_PREFIX } from "../../proposedPlan";
import {
  useEnvironmentSupportsThreadIgnore,
  useProject,
  useThreadProjection,
} from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { claimAsk, isStillMine } from "../coordinator/useCoordinatorNotes";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  type InboxCardAction,
  type InboxCardKind,
  type InboxCardModel,
  type InboxCardOption,
  type InboxOutcome,
  inboxRowFailed,
} from "./InboxCard";
import { pickInboxPrompts } from "./inboxPrompts";
import { holdInboxSend, type InboxSendHold, whileInboxSends } from "./inboxSendHold";
import type { InboxReplyMessage } from "./InboxReplyComposer";

const APPROVAL_HEADLINES: Record<ProviderRequestKind, string> = {
  command: "Allow the agent to run this command?",
  "file-read": "Allow the agent to read this file?",
  "file-change": "Allow the agent to change these files?",
  "mcp-elicitation": "A tool asks for your input",
  permission: "Allow the agent to continue?",
};

const APPROVAL_DECISIONS: ReadonlyArray<{
  readonly label: string;
  readonly decision: ProviderApprovalDecision;
}> = [
  { label: "Allow", decision: "accept" },
  { label: "Allow for this session", decision: "acceptForSession" },
  { label: "Decline", decision: "decline" },
];

const ANSWER_THE_REQUEST = "Answer the request first.";
const NOT_STARTED = "The task has not started yet.";

interface InputDraft {
  readonly key: string;
  readonly answers: Record<string, PendingUserInputDraftAnswer>;
  readonly index: number;
  /** One of the answers cannot be taken back, so the whole form waits for Undo. */
  readonly hold?: InboxSendHold | undefined;
}

function cardKind(row: InboxRow): InboxCardKind {
  if (row.activity === "queued") return "queued";
  if (row.activity !== null) return "working";
  switch (row.reason) {
    case "approval":
    case "input":
    case "guest":
    case "start-failed":
      return row.reason;
    default:
      return "report";
  }
}

function reportFailure(title: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : "An error occurred.",
    }),
  );
}

function numbered(
  options: ReadonlyArray<Omit<InboxCardOption, "number">>,
): ReadonlyArray<InboxCardOption> {
  return options.map((option, index) => ({ ...option, number: index + 1 }));
}

function option(
  label: string,
  run: InboxCardOption["run"],
  extra: {
    readonly recommended?: boolean;
    readonly description?: string | null;
    readonly selected?: boolean;
    readonly opensReply?: boolean;
    readonly preselect?: boolean;
  } = {},
): Omit<InboxCardOption, "number"> {
  return {
    label,
    run,
    recommended: extra.recommended ?? false,
    preselect: extra.preselect ?? false,
    description: extra.description ?? null,
    selected: extra.selected ?? false,
    ...(extra.opensReply ? { opensReply: true } : {}),
  };
}

/** An answer whose option starts with "Merge" is stamped Merged, every other one Sent. */
function sentOutcome(label: string): InboxOutcome {
  return label.startsWith("Merge") ? "merged" : "sent";
}

function runMs(run: InboxRow["thread"]["latestRun"]): number | null {
  if (run?.startedAt == null || run.completedAt == null) return null;
  const ms = Date.parse(run.completedAt) - Date.parse(run.startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

const NO_FACTS: InboxCardModel["facts"] = { filesChanged: null, runMs: null };

function mergeItReply(branch: string): string {
  return `${inboxOptionReply({ number: 1, text: "Merge it" })}\nMerge \`${branch}\` into the branch it was made from, on this machine. Do not push.`;
}

/**
 * What the focused card shows and does. `onActed` runs after an action that takes the row out of
 * its tab, with what the user did, so the page can show the row that takes its place. `onSendUndone` runs when a held
 * send is taken back, so the page can show that row's card again.
 */
export function useInboxCardModel(
  row: InboxRow | null,
  callbacks: {
    /** `held` when nobody can take the answer back, so it waits longer for Undo. */
    readonly onActed: (outcome: InboxOutcome, held?: boolean) => void;
    readonly onSendUndone: (key: string) => void;
  },
): InboxCardModel | null {
  const { onActed, onSendUndone } = callbacks;
  const thread = row?.thread ?? null;
  const threadRef = thread ? scopeThreadRef(thread.environmentId, thread.id) : null;
  const kind = row ? cardKind(row) : null;
  const projection = useThreadProjection(kind === null ? null : threadRef)?.projection ?? null;
  const project = useProject(
    thread ? scopeProjectRef(thread.environmentId, thread.projectId) : null,
  );
  const supportsIgnore = useEnvironmentSupportsThreadIgnore(thread?.environmentId ?? null);
  const threadActions = useThreadActions();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn);
  const setInteractionMode = useOrchestrationCommand(threadEnvironment.setInteractionMode);
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval);
  const respondToUserInput = useOrchestrationCommand(threadEnvironment.respondToUserInput);
  const setInboxPriority = useOrchestrationCommand(threadEnvironment.setInboxPriority);
  const startInboxTaskNow = useOrchestrationCommand(threadEnvironment.startInboxTaskNow);
  const retryInboxTask = useOrchestrationCommand(threadEnvironment.retryInboxTask);
  const [storedDraft, setDraft] = useState<InputDraft | null>(null);

  if (row === null || thread === null || threadRef === null || kind === null) return null;
  const { environmentId } = thread;
  const threadId = thread.id;

  const runThreadAction = (
    operation: Promise<AtomCommandResult<unknown, unknown>>,
    failureTitle: string,
    outcome: InboxOutcome,
  ) => {
    onActed(outcome);
    void operation.then((result) => reportFailure(failureTitle, result));
  };

  /** The answer to a request goes out at once: the agent stands still until it has it. */
  const sendNow = (
    answer: () => Promise<AtomCommandResult<unknown, unknown>>,
    hold?: InboxSendHold,
  ) => {
    const claimed = claimAsk(row);
    const send = async () => {
      if (!(await isStillMine(claimed))) return;
      reportFailure("Failed to send the answer", await answer());
    };
    if (hold === undefined) return void whileInboxSends(row.key, send());
    const { key } = row;
    holdInboxSend({
      label: `Answer sent → ${thread.title} · Z undo`,
      key,
      hold,
      send,
      onUndo: () => onSendUndone(key),
    });
  };

  /** `what` names the answer in the toast: "Option 2" or "Reply". */
  const sendReply = (
    text: string,
    what: string,
    outcome: InboxOutcome,
    plan?: { readonly planId: PlanId },
    added?: Pick<InboxReplyMessage, "context" | "attachments" | "onNotSent">,
    hold?: InboxSendHold,
  ) => {
    const claimed = claimAsk(row);
    const brief = inboxBriefMessage(text);
    const context = {
      ...brief.context,
      records: [...(added?.context?.records ?? []), ...brief.context.records],
    };
    const interactionMode = plan ? "default" : thread.interactionMode;
    const key = row.key;
    holdInboxSend({
      label: `${what} sent → ${thread.title} · Z undo`,
      key,
      hold,
      send: async () => {
        if (!(await isStillMine(claimed))) {
          added?.onNotSent?.();
          return;
        }
        const createdAt = new Date().toISOString();
        if (interactionMode !== thread.interactionMode) {
          const modeResult = await setInteractionMode({
            environmentId,
            input: { threadId, interactionMode, createdAt },
          });
          if (modeResult._tag === "Failure") {
            reportFailure("Failed to send the answer", modeResult);
            added?.onNotSent?.();
            return;
          }
        }
        const result = await startTurn({
          environmentId,
          input: {
            threadId,
            message: {
              messageId: newMessageId(),
              role: "user",
              text: brief.text,
              context,
              attachments: [...(added?.attachments ?? [])],
            },
            modelSelection: thread.modelSelection,
            runtimeMode: thread.runtimeMode,
            interactionMode,
            ...(plan ? { sourceProposedPlan: { threadId, planId: plan.planId } } : {}),
            createdAt,
          },
        });
        reportFailure("Failed to send the answer", result);
        if (result._tag === "Failure") added?.onNotSent?.();
      },
      onUndo: () => {
        added?.onNotSent?.();
        onSendUndone(key);
      },
    });
    // Only Needs you moves on: an answer from another tab keeps its card open.
    if (row.tab === "needs-you") onActed(outcome, hold !== undefined);
  };

  const lastItem = projection?.turnItems.findLast((item) => item.type === "assistant_message");
  const lastMessage = lastItem?.type === "assistant_message" ? lastItem : undefined;
  const requests = projection ? derivePendingThreadRequests(projection) : null;
  const base = {
    row,
    kind,
    project,
    prompts:
      projection === null
        ? null
        : pickInboxPrompts(
            projection.messages.map((message) => ({
              ...message,
              createdAt: DateTime.formatIso(message.createdAt),
            })),
          ),
    status: null,
    askId: null,
    questionId: null,
    lastMessage: lastMessage?.text ?? "",
    headlineReliability: null,
    ask: null,
    facts: NO_FACTS,
    fields: [],
    decided: [],
    note: null,
    detail: null,
    body: null,
    details: null,
    cwd: thread.worktreePath ?? project?.workspaceRoot,
    options: [] as ReadonlyArray<InboxCardOption>,
    submit: null,
    startNow: null,
    setPriority: (priority: Parameters<InboxCardModel["setPriority"]>[0]) => {
      void setInboxPriority({ environmentId, input: { threadId, priority } });
    },
  };

  const done = ((): InboxCardModel["done"] => {
    if (row.tab === "later" && effectiveIgnored(thread)) {
      return {
        label: "Back to inbox",
        disabledReason: null,
        run: () =>
          runThreadAction(
            threadActions.unignoreThread(threadRef),
            "Failed to stop ignoring thread",
            "done",
          ),
      };
    }
    if (row.tab === "later") {
      return {
        label: "Back to inbox",
        disabledReason: null,
        run: () =>
          runThreadAction(threadActions.unsnoozeThread(threadRef), "Failed to wake thread", "done"),
      };
    }
    if (row.tab === "done") {
      return {
        label: "Not done",
        disabledReason: null,
        run: () =>
          runThreadAction(
            threadActions.unsettleThread(threadRef),
            "Failed to unsettle thread",
            "done",
          ),
      };
    }
    if (kind === "queued" || kind === "start-failed") {
      return {
        label: "Cancel task",
        disabledReason: null,
        run: () =>
          runThreadAction(threadActions.archiveThread(threadRef), "Failed to cancel task", "done"),
      };
    }
    const disabledReason =
      kind === "approval" || kind === "input"
        ? ANSWER_THE_REQUEST
        : kind === "working"
          ? "The agent is still working."
          : null;
    return {
      label: "Done",
      disabledReason,
      run: () =>
        runThreadAction(threadActions.settleThread(threadRef), "Failed to settle thread", "done"),
    };
  })();

  const reply: InboxCardModel["reply"] = {
    disabledReason:
      kind === "approval" || kind === "input"
        ? ANSWER_THE_REQUEST
        : kind === "queued" || kind === "start-failed"
          ? NOT_STARTED
          : null,
    run: (message) => sendReply(message.text, "Reply", "sent", undefined, message, message.hold),
  };

  const later: InboxCardAction<string> = {
    disabledReason:
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest != null
        ? ANSWER_THE_REQUEST
        : (thread.pendingGuestMessageCount ?? 0) > 0
          ? "Answer the guest message first."
          : null,
    run: (snoozedUntil) =>
      runThreadAction(
        threadActions.snoozeThread(threadRef, snoozedUntil),
        "Failed to snooze thread",
        "later",
      ),
  };

  const ignore: InboxCardModel["ignore"] =
    supportsIgnore && (row.tab === "needs-you" || row.tab === "in-progress")
      ? {
          disabledReason:
            kind === "approval" || kind === "input"
              ? ANSWER_THE_REQUEST
              : (later.disabledReason ??
                (kind === "queued" || kind === "start-failed" ? NOT_STARTED : null)),
          run: () =>
            runThreadAction(
              threadActions.ignoreThread(threadRef),
              "Failed to ignore thread",
              "ignored",
            ),
        }
      : null;

  const common = { ...base, done, reply, later, ignore };

  switch (kind) {
    case "approval":
      return { ...common, ...approvalCard(requests?.approvals[0] ?? null) };
    case "input":
      return { ...common, ...inputCard(requests?.userInputs[0] ?? null) };
    case "guest":
      return {
        ...common,
        headline: "A guest message waits for you",
        note: "Open the thread to send or dismiss it.",
      };
    case "start-failed":
      return {
        ...common,
        headline: "The task could not start",
        detail: thread.inbox?.holdError ?? null,
        options: numbered([
          option(
            "Try again",
            () => {
              void retryInboxTask({ environmentId, input: { threadId } });
              onActed("sent");
            },
            { recommended: true },
          ),
        ]),
      };
    case "queued": {
      const startNow = thread.inbox?.startNow
        ? null
        : () => void startInboxTaskNow({ environmentId, input: { threadId } });
      return {
        ...common,
        headline: thread.title,
        note: startNow
          ? `Waiting for a free slot (#${row.queuePosition ?? 1} in line).`
          : "Starting as soon as the server picks it up.",
        options: startNow ? numbered([option("Start now", startNow)]) : [],
        startNow,
      };
    }
    case "working":
      return {
        ...common,
        headline: thread.title,
        note:
          row.activity === "connecting"
            ? "The agent is connecting."
            : row.activity === "waiting"
              ? "The agent is waiting on background work."
              : "The agent is working. It will show up in Needs you when it is done.",
      };
    case "report":
      return { ...common, ...reportCard() };
  }

  function approvalCard(approval: ThreadPendingApproval | null) {
    if (approval === null) {
      return {
        headline:
          thread?.pendingSubagentRequest === "approval"
            ? "A subagent asks for approval"
            : "The agent asks for approval",
        note: projection === null ? "Loading the request…" : "Open the thread to answer it.",
      };
    }
    const live = approval.responseCapability === "live";
    return {
      askId: approval.requestId,
      headline: APPROVAL_HEADLINES[approval.requestKind],
      note: live ? (approval.reason ?? null) : "This request can no longer be answered here.",
      detail: approval.detail ?? null,
      options: live
        ? numbered(
            APPROVAL_DECISIONS.map(({ label, decision }) =>
              option(label, (hold) => {
                sendNow(
                  () =>
                    respondToApproval({
                      environmentId,
                      input: { threadId, requestId: approval.requestId, decision },
                    }),
                  hold,
                );
                onActed(decision === "decline" ? "declined" : "approved", hold !== undefined);
              }),
            ),
          )
        : [],
    };
  }

  function inputCard(request: ThreadPendingUserInput | null) {
    if (request === null) {
      return {
        headline:
          thread?.pendingSubagentRequest === "user_input"
            ? "A subagent has a question"
            : "The agent has a question",
        note: projection === null ? "Loading the question…" : "Open the thread to answer it.",
      };
    }
    const draftKey = `${row?.key}:${request.requestId}`;
    const draft: InputDraft =
      storedDraft?.key === draftKey ? storedDraft : { key: draftKey, answers: {}, index: 0 };
    const index = Math.min(draft.index, request.questions.length - 1);
    const question = request.questions[index];
    if (question === undefined || request.responseCapability === "not_resumable") {
      return {
        headline: "The agent has a question",
        note: "This question can no longer be answered here.",
      };
    }
    const progress =
      request.questions.length > 1 ? ` (${index + 1} of ${request.questions.length})` : "";
    if (question.options.length === 0) {
      return {
        headline: question.question,
        note: `This question needs a written answer${progress}. Open the thread to answer it.`,
      };
    }
    const submitAll = (
      answers: Record<string, PendingUserInputDraftAnswer>,
      hold: InboxSendHold | undefined,
    ) => {
      const resolved = buildPendingUserInputAnswers(request.questions, answers);
      if (resolved === null) return;
      sendNow(
        () =>
          respondToUserInput({
            environmentId,
            input: { threadId, requestId: request.requestId, answers: resolved },
          }),
        hold,
      );
      onActed("sent", hold !== undefined);
    };
    const advance = (
      answers: Record<string, PendingUserInputDraftAnswer>,
      hold: InboxSendHold | undefined,
    ) => {
      if (index + 1 < request.questions.length) {
        setDraft({ key: draftKey, answers, index: index + 1, hold });
      } else {
        // The form is on its way, so what comes back after Undo starts without the hold.
        setDraft({ key: draftKey, answers, index });
        submitAll(answers, hold);
      }
    };
    const selected = draft.answers[question.id]?.selectedOptionValues ?? [];
    return {
      askId: request.requestId,
      questionId: question.id,
      headline: question.question,
      note: `${question.header}${progress}${question.multiSelect ? ". Pick any, then press Enter." : ""}`,
      options: numbered(
        question.options.map((entry) => {
          const value = entry.value ?? entry.label;
          return option(
            entry.label,
            (pressed) => {
              const hold = pressed ?? draft.hold;
              const answers = {
                ...draft.answers,
                [question.id]: togglePendingUserInputOptionSelection(
                  question,
                  draft.answers[question.id],
                  value,
                ),
              };
              if (question.multiSelect) setDraft({ key: draftKey, answers, index, hold });
              else advance(answers, hold);
            },
            { description: entry.description, selected: selected.includes(value) },
          );
        }),
      ),
      submit:
        question.multiSelect && selected.length > 0
          ? () => advance(draft.answers, draft.hold)
          : null,
    };
  }

  function reportCard() {
    if (row === null || thread === null) return { headline: "" };
    if (row.reason === "plan") {
      const latestRunId = thread.latestRun?.runId ?? null;
      const plans = (projection?.plans ?? []).flatMap((entry) =>
        entry.kind === "proposed_plan" ? [entry] : [],
      );
      const plan = plans.findLast((entry) => entry.runId === latestRunId) ?? plans.at(-1);
      if (plan !== undefined) {
        return {
          headline: "The plan is ready",
          body: plan.markdown,
          options: numbered([
            option(
              "Implement the plan",
              () =>
                sendReply(
                  `${PLAN_IMPLEMENTATION_PROMPT_PREFIX}${plan.markdown.trim()}`,
                  "Option 1",
                  "sent",
                  { planId: plan.id },
                ),
              { recommended: true },
            ),
          ]),
        };
      }
    }
    const report = parseAgentReport(lastMessage?.text ?? "");
    const pickOption = (entry: AgentReportOption, hold?: InboxSendHold) =>
      sendReply(
        inboxOptionReply(entry),
        `Option ${entry.number}`,
        sentOutcome(entry.text),
        undefined,
        undefined,
        hold,
      );
    const failed = inboxRowFailed(row);
    const filesChanged = runFilesChanged(
      projection?.checkpoints ?? [],
      thread.latestRun?.runId ?? null,
    );
    const fallback =
      report.options.length > 0
        ? report.options.map((entry) =>
            option(entry.text, (hold) => pickOption(entry, hold), {
              recommended: entry.recommended,
              preselect: entry.recommended,
              description: entry.cost,
            }),
          )
        : failed
          ? [
              row.reason === "limited"
                ? option("Continue", () => sendReply("Continue.", "Option 1", "sent"), {
                    recommended: true,
                  })
                : option("Try again", () => sendReply("Try again.", "Option 1", "sent"), {
                    recommended: true,
                  }),
            ]
          : thread.branch !== null && thread.worktreePath !== null && (filesChanged ?? 0) > 0
            ? mergeOffer(thread.branch)
            : [];
    return {
      askId: lastMessage?.runId ?? null,
      status: failed ? ("blocked" as const) : report.status,
      headline: report.headline ?? thread.title,
      headlineReliability: report.headlineReliability,
      ask: report.ask,
      decided: report.decided,
      facts: { filesChanged, runMs: runMs(thread.latestRun) },
      fields: report.fields,
      body: report.body.trim().length > 0 ? report.body : null,
      details: report.details,
      note:
        projection === null
          ? "Loading the report…"
          : lastMessage === undefined
            ? "The agent left no message."
            : null,
      options: numbered(fallback),
    };
  }

  /** The app's own offer when a worktree run ends with no options. The agent does the merge. */
  function mergeOffer(branch: string) {
    return [
      option("Merge it", () => sendReply(mergeItReply(branch), "Option 1", "merged"), {
        recommended: true,
      }),
      option("Change something first", () => {}, { opensReply: true }),
    ];
  }
}
