// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  type AtomCommand,
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { CoordinatorDecision } from "@t3tools/contracts/coordinatorNotes";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { isCoordinatorThreadId, makeCoordinatorThreadId } from "@t3tools/contracts/coordinatorMap";
import { DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import { coordinatorBriefMessage } from "@t3tools/shared/coordinator";
import { inboxBriefMessage } from "@t3tools/shared/inbox";
import { findProviderModel, isProviderRunnable } from "@t3tools/shared/listedModels";
import { createModelSelection, normalizeSelectionOptions } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";

import type { ComposerImageAttachment } from "../../composerDraftStore";
import { buildMessageContext } from "../../lib/composerContextRecords";
import { newMessageId, newThreadId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShell, waitForThreadShell } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { waitForAtomValue } from "../../state/waitForAtomValue";
import { boundAttachmentIds } from "../ChatView.logic";
import { prepareTurnAttachments } from "../chat/chatViewSend";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { coordinatorBoxTarget, useCoordinatorUi } from "./coordinatorUi";
import { hasQuestion, type MapSession } from "./mapModel";
import { stillFaults } from "./CheckResult";
import { askOf, type OpenNotes, stuckCheckOf } from "./mapMood";
import { mapEnvironmentIdAtom } from "./useCoordinatorMap";
import { changeCoordinatorNotes, claimAsk, openNotesAtom } from "./useCoordinatorNotes";

/** How long a question may stay out of the line while the coordinator has its answer. */
const LONGEST_HANDOVER_MS = 10 * 60_000;
const CLAUDE = ProviderDriverKind.make("claudeAgent");

const coordinatorThreadAtom = Atom.make((get): EnvironmentThreadShell | null => {
  const environmentId = get(mapEnvironmentIdAtom);
  if (environmentId === null) return null;
  const [newest] = get(environmentThreadShells.environmentThreadsAtom(environmentId))
    .filter((thread) => isCoordinatorThreadId(thread.id) && thread.archivedAt === null)
    .toSorted((a, b) => DateTime.toEpochMillis(b.createdAt) - DateTime.toEpochMillis(a.createdAt));
  return newest === undefined
    ? null
    : get(environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, newest.id)));
}).pipe(Atom.withLabel("web-coordinator-thread"));

/** The strongest Claude model with a high effort, else what a new task starts with. */
const firstModelAtom = Atom.make((get): ModelSelection | null => {
  const environmentId = get(mapEnvironmentIdAtom);
  if (environmentId === null) return null;
  const config = get(serverEnvironment.configValueAtom(environmentId));
  const settings = get(serverEnvironment.settingsValueAtom(environmentId));
  if (config === null || settings === null) return null;
  const source = { settings, providers: config.providers, managedPolicy: config.managedPolicy };
  for (const provider of config.providers) {
    if (provider.driver !== CLAUDE || !isProviderRunnable(source, null, provider)) continue;
    const model = findProviderModel(provider, DEFAULT_MODEL_BY_PROVIDER[CLAUDE] ?? "");
    if (model === undefined) continue;
    return normalizeSelectionOptions(
      createModelSelection(provider.instanceId, model.slug, [{ id: "effort", value: "high" }]),
      provider.driver,
      model.capabilities,
    );
  }
  return scheduledTaskDefaultModel(source, null);
}).pipe(Atom.withLabel("web-coordinator-first-model"));

/** It waits for the user, so it goes on only in its own chat. */
export const isStuck = (thread: EnvironmentThreadShell) =>
  thread.hasPendingApprovals || thread.hasPendingUserInput;

export const isAtWork = (thread: EnvironmentThreadShell) =>
  threadRuntimeIsActive(thread.runtime) && !isStuck(thread);

/** What is going on, in a few words. Null while it only waits for the next message. */
export function coordinatorState(thread: EnvironmentThreadShell): string | null {
  if (isStuck(thread)) return "It waits for you in its own chat";
  if (isAtWork(thread)) return "Works on it";
  return thread.latestRun?.status === "failed" ? "Something went wrong" : null;
}

/** It said something that the user has not looked at. */
export const hasNews = (thread: EnvironmentThreadShell) => {
  const endedAt = thread.latestRun?.completedAt ?? null;
  return (
    endedAt !== null &&
    (thread.lastVisitedAt == null || Date.parse(thread.lastVisitedAt) < Date.parse(endedAt))
  );
};

export function useCoordinator() {
  const picked = useCoordinatorUi((state) => state.model);
  const thread = useAtomValue(coordinatorThreadAtom);
  const firstModel = useAtomValue(firstModelAtom);
  return {
    /** The computer that it runs on. Null without a server that keeps a map. */
    environmentId: useAtomValue(mapEnvironmentIdAtom),
    /** Null until the user writes to it for the first time. */
    thread,
    model: thread?.modelSelection ?? picked ?? firstModel,
  };
}

async function runOrTell<W, A, E>(
  title: string,
  command: AtomCommand<W, A, E>,
  value: W,
): Promise<AtomCommandResult<A, E>> {
  const result = await runAtomCommand(appAtomRegistry, command, value, {
    label: command.label,
    reportFailure: false,
    reportDefect: true,
  });
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: error instanceof Error ? error.message : "An error occurred.",
      }),
    );
  }
  return result;
}

export function chooseCoordinatorModel(model: ModelSelection) {
  const thread = appAtomRegistry.get(coordinatorThreadAtom);
  if (thread === null) return useCoordinatorUi.setState({ model });
  void runOrTell("The coordinator keeps its model", threadEnvironment.setModelSelection, {
    environmentId: thread.environmentId,
    input: { threadId: thread.id, modelSelection: model },
  });
}

export function markCoordinatorRead() {
  const thread = appAtomRegistry.get(coordinatorThreadAtom);
  if (thread === null || !hasNews(thread)) return;
  void runAtomCommand(appAtomRegistry, threadEnvironment.visit, {
    environmentId: thread.environmentId,
    input: { threadId: thread.id, visitedAt: thread.latestRun!.completedAt! },
  });
}

interface Words {
  readonly messageId: MessageId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  /** What the box added to the words, such as the names of the pictures. */
  readonly context: OrchestrationMessageContext | null;
  readonly sessions: ReadonlyArray<MapSession>;
  /** The session that the words are for, and what the user saw when they wrote. */
  readonly about?: { readonly session: MapSession; readonly question: string };
}

/** What the user reads on the card of a session: the plain words when there are some. */
function saysOf(open: OpenNotes | null, session: MapSession): string {
  const stuck = stuckCheckOf(open, session.row);
  if (stuck) {
    return [stillFaults(stuck), ...stuck.faults.map(({ what }) => what)].join(". ");
  }
  const ask = askOf(open, session.row);
  const [card] = ask?.state === "ready" ? ask.cards : [];
  return card === undefined ? session.summary : [card.title, ...card.lines].join(" ");
}

const NOT_SENT = "The coordinator did not get your message";

async function send(words: Words): Promise<boolean> {
  const { messageId, text, attachments, context, sessions, about } = words;
  const environmentId = appAtomRegistry.get(mapEnvironmentIdAtom);
  if (environmentId === null) return false;
  const open = appAtomRegistry.get(openNotesAtom);
  const message = {
    messageId,
    role: "user" as const,
    attachments,
    ...coordinatorBriefMessage({
      text,
      context,
      sessions: sessions
        .filter((session) => session.ref.environmentId === environmentId)
        .map((session) => ({
          threadId: session.ref.threadId,
          project: session.projectTitle,
          title: session.title,
          state: session.label,
          says: saysOf(open, session),
        })),
      about: about && {
        threadId: about.session.ref.threadId,
        title: about.session.title,
        question: about.question,
      },
      notebook: open?.notes,
    }),
  };
  const createdAt = new Date().toISOString();
  const thread = appAtomRegistry.get(coordinatorThreadAtom);
  if (thread !== null) {
    const { modelSelection, runtimeMode, interactionMode } = thread;
    const result = await runOrTell(NOT_SENT, threadEnvironment.startTurn, {
      environmentId,
      input: {
        threadId: thread.id,
        message,
        modelSelection,
        runtimeMode,
        interactionMode,
        createdAt,
      },
    });
    return result._tag === "Success";
  }

  const modelSelection = useCoordinatorUi.getState().model ?? appAtomRegistry.get(firstModelAtom);
  if (modelSelection === null) {
    toastManager.add({
      type: "error",
      title: NOT_SENT,
      description: "It needs an agent that is signed in. Add one in the settings.",
    });
    return false;
  }
  const place = await runOrTell(NOT_SENT, projectEnvironment.openScratch, {
    environmentId,
    input: {},
  });
  if (place._tag === "Failure") return false;
  const threadId = makeCoordinatorThreadId(newThreadId());
  // It writes to sessions of every mode, which a session with fewer rights may not do.
  const modes = { runtimeMode: "full-access", interactionMode: "default" } as const;
  const result = await runOrTell(NOT_SENT, threadEnvironment.startTurn, {
    environmentId,
    input: {
      threadId,
      message,
      modelSelection,
      ...modes,
      bootstrap: {
        createThread: {
          projectId: place.value.id,
          title: "Coordinator",
          modelSelection,
          ...modes,
          branch: null,
          worktreePath: null,
          createdAt,
        },
      },
      createdAt,
    },
  });
  if (result._tag === "Failure") return false;
  await waitForThreadShell(scopeThreadRef(environmentId, threadId));
  return true;
}

/** The pictures as the server knows them. Null when one did not arrive there. */
async function uploadedContent(
  environmentId: EnvironmentId,
  images: ReadonlyArray<ComposerImageAttachment>,
): Promise<Pick<Words, "attachments" | "context"> | null> {
  try {
    const attachments = await prepareTurnAttachments({
      environmentId,
      attachments: images,
      usesAttachmentUploads: true,
      draftTarget: coordinatorBoxTarget(environmentId),
    });
    const ids = boundAttachmentIds(attachments, images);
    const context = buildMessageContext({
      terminalContexts: [],
      reviewComments: [],
      previewAnnotations: [],
      attachments: images.map((attachment, index) => ({
        attachment,
        attachmentId: ids[index] ?? attachment.id,
      })),
    });
    return { attachments, context: context ?? null };
  } catch (error) {
    toastManager.add({
      type: "error",
      title: NOT_SENT,
      description: error instanceof Error ? error.message : "A picture did not arrive.",
    });
    return null;
  }
}

/** One after the other, so two first messages never make two coordinators. */
let last: Promise<unknown> = Promise.resolve();

/** False when the words did not reach the coordinator. The user has read why. */
function askCoordinator(words: Words): Promise<boolean> {
  const next = last.then(() => send(words));
  last = next.catch(() => undefined);
  return next;
}

/** Sends what stands in the coordinator's own box, and opens the chat. */
export async function tellCoordinator(sessions: ReadonlyArray<MapSession>) {
  const environmentId = appAtomRegistry.get(mapEnvironmentIdAtom);
  const { chatText, chatImages: images, chatSends: before } = useCoordinatorUi.getState();
  const text = chatText.trim();
  if (environmentId === null || (text === "" && images.length === 0)) return;
  const messageId = newMessageId();
  useCoordinatorUi.setState({
    open: null,
    chat: true,
    chatText: "",
    chatImages: [],
    chatSends: { messageId, text, images },
  });
  for (const image of before?.images ?? []) URL.revokeObjectURL(image.previewUrl);
  const content = await uploadedContent(environmentId, images);
  if (
    content !== null &&
    (await askCoordinator({
      messageId,
      text: text || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
      ...content,
      sessions,
    }))
  )
    return;
  useCoordinatorUi.setState(({ chatText, chatImages, chatSends }) => ({
    chatSends: chatSends?.messageId === messageId ? null : chatSends,
    chatText: [text, chatText].filter((part) => part.trim() !== "").join("\n\n"),
    chatImages: [...images, ...chatImages],
  }));
}

/**
 * Gives the coordinator the user's words for one session, and resolves when it is through with
 * them. Words that it could not pass on come back to the question, with what it says about them.
 */
export async function handToCoordinator(
  words: Words & { readonly about: NonNullable<Words["about"]> },
): Promise<boolean> {
  const { session } = words.about;
  const before = appAtomRegistry.get(coordinatorThreadAtom);
  const wasBusy = before !== null && isAtWork(before);
  const target = readThreadShell(session.ref);
  if (!(await askCoordinator(words))) return false;
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: coordinatorThreadAtom,
    predicate: (thread) =>
      thread !== null &&
      !isAtWork(thread) &&
      (wasBusy || thread.latestRun?.runId !== before?.latestRun?.runId),
    timeoutMs: LONGEST_HANDOVER_MS,
  });
  const now = readThreadShell(session.ref);
  const isPassedOn =
    now?.latestUserMessageAt !== target?.latestUserMessageAt ||
    (target?.hasPendingUserInput === true && now?.hasPendingUserInput === false);
  const thread = appAtomRegistry.get(coordinatorThreadAtom);
  if (hasQuestion(session) && !isPassedOn) {
    const said = thread !== null && !isStuck(thread) ? (thread.latestReport?.line ?? "") : "";
    useCoordinatorUi.setState(({ notes }) => ({
      notes: {
        ...notes,
        [session.key]: {
          since: session.since,
          text: said || "I could not pass your words on. My own chat says why.",
        },
      },
    }));
  }
  if (hasQuestion(session) || isPassedOn) markCoordinatorRead();
  return true;
}

/**
 * Sends the session what the user wants instead of a decision of the coordinator, as the user's
 * own message. False when it did not arrive, and the user has read why.
 */
export async function takeDecisionBack(
  row: InboxRow,
  decision: CoordinatorDecision,
  answer: { readonly text: string; readonly to: string },
): Promise<boolean> {
  // This answer comes after the coordinator's on purpose, so it goes out whatever the claim says.
  await claimAsk(row);
  const { environmentId, id: threadId, modelSelection, runtimeMode, interactionMode } = row.thread;
  const { text, context } = inboxBriefMessage(answer.text);
  // The earlier answer stands beside the message: only the user's words may count as theirs.
  const takenBack = { question: decision.asked, answer: decision.what };
  const result = await runOrTell(
    "The session did not get your words",
    threadEnvironment.startTurn,
    {
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          context: {
            ...context,
            records: context.records.map((record) =>
              "payload" in record && typeof record.payload === "object" && record.payload !== null
                ? {
                    ...record,
                    payload: {
                      ...record.payload,
                      takenBack: {
                        ...takenBack,
                        note: "The coordinator gave you this answer. The user takes it back, and the message says what counts now.",
                      },
                    },
                  }
                : record,
            ),
          },
          attachments: [],
        },
        modelSelection,
        runtimeMode,
        interactionMode,
        createdAt: new Date().toISOString(),
      },
    },
  );
  if (result._tag === "Failure") return false;
  await changeCoordinatorNotes({ type: "decision-changed", id: decision.id, to: answer.to });
  return true;
}
