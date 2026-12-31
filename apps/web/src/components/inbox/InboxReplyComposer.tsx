import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import type { InboxRow } from "@t3tools/client-runtime/state/inbox";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { isTriggerAtPromptStart } from "@t3tools/shared/composerTrigger";
import { projectScriptCwd } from "@t3tools/shared/projectScripts";
import { msg, T, useGT, useMessages } from "gt-react";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";

import {
  collapseExpandedComposerCursor,
  detectComposerTrigger,
  extendReplacementRangeForTrailingSpace,
  replaceTextRange,
} from "../../composer-logic";
import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import {
  releaseAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { attachmentUploadBlockReason } from "../../lib/attachmentUploadState";
import { buildMessageContext } from "../../lib/composerContextRecords";
import {
  type ComposerContextReference,
  inlineContextReferenceReplacement,
  removeInlineContextReference,
} from "@t3tools/client-runtime/composer-editor/inline-context-references";
import type { MessageResolver } from "../../i18n/messages";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProject, useServerConfigs } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import {
  boundAttachmentIds,
  deriveComposerSendState,
  formatOutgoingPrompt,
} from "../ChatView.logic";
import {
  type ComposerPromptEditorHandle,
  ComposerPromptEditorTiptap,
} from "../ComposerPromptEditorTiptap";
import { ComposerAlarmButton } from "../chat/ComposerAlarmButton";
import {
  ComposerAttachButton,
  ComposerAttachInput,
  ComposerAttachmentMediaRow,
} from "../chat/ComposerAttachmentStrip";
import {
  type ComposerCommandItem,
  ComposerCommandMenu,
  composerCommandItemText,
  composerSuggestionOptionId,
} from "../chat/ComposerCommandMenu";
import { ComposerCommandMenuLayer } from "../chat/ComposerCommandMenuLayer";
import { ComposerPromptLengthValidation } from "../chat/ComposerPromptLengthValidation";
import { ComposerSurface, composerMainSurfaceClassName } from "../chat/ComposerSurface";
import {
  classifyComposerAttachmentFile,
  shouldHandleComposerAttachmentPaste,
} from "../chat/composerAttachmentFiles";
import { resolveComposerMenuActiveItemId } from "../chat/composerMenuHighlight";
import {
  getComposerPromptInjectionState,
  getComposerProviderState,
} from "../chat/composerProviderState";
import { getComposerPromptLengthValidationMessage } from "../chat/composerSubmission";
import { prepareTurnAttachments } from "../chat/chatViewSend";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import {
  countPreparingComposerImages,
  usePreparingComposerImages,
} from "../chat/preparingComposerImages";
import { useComposerAttachmentIntake } from "../chat/useComposerAttachmentIntake";
import { useComposerMenuItems } from "../chat/useComposerMenuItems";
import { useComposerTriggerState } from "../chat/useComposerTriggerState";
import { useProviderWorkspaceSnapshotRefresh } from "../chat/useProviderWorkspaceSnapshotRefresh";
import { makeWorkspaceFileDropHandlers, splitTransferredFiles } from "../chat/workspaceFileDrop";
import {
  ComposerContextActionsContext,
  composerContextRecordsFromDraft,
} from "../composerContextPresentation";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { toastManager } from "../ui/toast";
import { cn } from "~/lib/utils";

/**
 * What a reply sends: the text, and the context records and attachments the composer added.
 * The card adds the Inbox brief to the context, then holds the send for its undo window.
 */
export interface InboxReplyMessage {
  readonly text: string;
  readonly context: OrchestrationMessageContext | null;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  /** Undo took it back, or the server did not take it. */
  readonly onNotSent?: () => void;
}

/** The unsent content of a reply box that outlives the box. */
export interface ReplyDraft {
  readonly text: string;
  readonly images: ReadonlyArray<ComposerImageAttachment>;
}

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const NO_SKILLS: ServerProvider["skills"] = [];
const NO_SLASH_COMMANDS: ServerProvider["slashCommands"] = [];
const NO_IDS: ReadonlyArray<string> = [];
// A reply keeps the thread's model, so it offers no model mentions.
const NO_MODEL_MENTIONS: Parameters<typeof useComposerMenuItems>[0]["modelMentions"] = {
  instanceEntries: [],
  modelOptionsByInstance: new Map(),
};

/** Only skills and provider commands travel in a reply's text; the other menus edit thread state. */
function replyTrigger(text: string, expandedCursor: number) {
  const trigger = detectComposerTrigger(text, expandedCursor);
  return trigger?.kind === "skill" || trigger?.kind === "slash-command" ? trigger : null;
}

function showAttachError(m: MessageResolver, description: string) {
  toastManager.add({ type: "error", title: m(msg("Image not added")), description });
}

/**
 * The reply box of an Inbox card, built from T3's composer parts: `/` and `$` open the thread
 * provider's skill menu, images paste, drop or attach as thumbnails. `Enter` sends,
 * `Shift+Enter` starts a new line, `Esc` closes the menu and then cancels.
 */
export function InboxReplyComposer(props: {
  readonly thread: InboxRow["thread"];
  readonly onSend: (message: InboxReplyMessage) => void;
  readonly onCancel: () => void;
  /** Names the box, instead of "Reply". */
  readonly label?: string;
  /** Stands in the empty box, instead of its name. */
  readonly placeholder?: string;
  readonly autoFocus?: boolean;
  readonly editorRef?: RefObject<ComposerPromptEditorHandle | null>;
  /** Stands beside the button for images. */
  readonly controls?: ReactNode;
  /** Why the text cannot go out now. It stays in the box. */
  readonly blockedReason?: string | null;
  /** Without it, what is not sent is gone when the box closes. */
  readonly draft?: {
    /** Read once, when the box opens. */
    readonly initial: () => ReplyDraft | null;
    readonly onChange: (draft: ReplyDraft | null) => void;
    /** The message did not leave after all. */
    readonly onReturn: (draft: ReplyDraft) => void;
  };
  /** The box can also set an alarm with its text. The button stands where Cancel is. */
  readonly alarm?: { readonly disabledReason: string | null; readonly onArmed?: () => void };
}) {
  const { thread, draft, autoFocus = true } = props;
  const { environmentId } = thread;
  const settings = useEnvironmentSettings(environmentId);
  const { resolvedTheme } = useTheme();
  const project = useProject(scopeProjectRef(environmentId, thread.projectId));
  const gitCwd = project
    ? projectScriptCwd({
        project: { cwd: project.workspaceRoot },
        worktreePath: thread.worktreePath,
      })
    : null;
  const providerEntry = providerInstanceEntriesFor(
    useEnvironmentProviders().get(environmentId) ?? NO_PROVIDERS,
    settings,
    thread.projectId,
  ).find((entry) => entry.instanceId === thread.modelSelection.instanceId);
  const skills = providerEntry
    ? resolveProviderSkillsForCwd(providerEntry.snapshot, gitCwd)
    : NO_SKILLS;
  const slashCommands = providerEntry
    ? resolveProviderSlashCommandsForCwd(providerEntry.snapshot, gitCwd)
    : NO_SLASH_COMMANDS;
  const { refresh: refreshSkillsOnTyping, scanning: workspaceSkillsScanning } =
    useProviderWorkspaceSnapshotRefresh({
      environmentId,
      gitCwd,
      instanceId: providerEntry?.instanceId,
    });
  // Like ChatView: a known server config means the server takes attachment uploads.
  const supportsAttachmentUploads = useServerConfigs().get(environmentId) != null;
  const linkedEnvironments = useLinkedEnvironments(environmentId);

  // Local state, not the composer draft store: the reply must never touch the thread's own
  // composer draft.
  const [prompt, setPrompt] = useState(() => draft?.initial()?.text ?? "");
  const [cursor, setCursor] = useState(0);
  const promptRef = useRef(prompt);
  const [images, setImages] = useState<ComposerImageAttachment[]>(() => [
    ...(draft?.initial()?.images ?? []),
  ]);
  const imagesRef = useRef(images);
  const noFilesRef = useRef<ComposerFileAttachment[]>([]);
  const notRevertingRef = useRef(false);
  const unmountedRef = useRef(false);
  const ownEditorRef = useRef<ComposerPromptEditorHandle>(null);
  const editorRef = props.editorRef ?? ownEditorRef;
  const attachInputRef = useRef<HTMLInputElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLDivElement | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const gt = useGT();
  const m = useMessages();
  const reactId = useId();
  const suggestionListId = `${reactId}-inbox-reply-suggestions`;
  const attachmentTargetKey = `inbox-reply:${reactId}`;
  const preparingImages = usePreparingComposerImages(attachmentTargetKey);
  const uploadsByImageId = useAttachmentUploadStore((state) => state.uploadsByImageId);

  const { trigger, setTrigger, resolveTrigger, dismissTrigger } = useComposerTriggerState(
    () => null,
  );
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const [highlightedSearchKey, setHighlightedSearchKey] = useState<string | null>(null);
  const menu = useComposerMenuItems({
    composerTrigger: trigger,
    workspaceSkillsScanning,
    environmentId,
    linkedEnvironments,
    gitCwd,
    activeThreadId: thread.id,
    pullRequestProjectId: null,
    pullRequestRepository: null,
    threadPullRequests: undefined,
    compactSlashCommandAvailable: false,
    forkAvailable: false,
    secretAvailable: false,
    slashCommandAtPromptStart:
      trigger?.kind === "slash-command" && isTriggerAtPromptStart(prompt, trigger),
    sideChatAvailable: false,
    sideChatDisabledReason: null,
    selectedProvider: providerEntry?.driverKind ?? ProviderDriverKind.make("unconfigured"),
    selectedProviderSkills: skills,
    selectedProviderSlashCommands: slashCommands,
    showSkillsInSlashMenu: settings.showSkillsInSlashMenu,
    questionAttachmentTarget: null,
    freshSessionAvailable: false,
    modelMentions: NO_MODEL_MENTIONS,
  });
  // `/model` changes the thread, which a reply cannot carry.
  const menuItems = menu.items.filter((item) => item.type !== "slash-command");
  const menuSearchKey = trigger
    ? `${suggestionListId}:${trigger.kind}:${trigger.query.trim().toLowerCase()}`
    : null;
  const activeMenuItemId = resolveComposerMenuActiveItemId({
    items: menuItems,
    highlightedItemId,
    currentSearchKey: menuSearchKey,
    highlightedSearchKey,
  });
  const activeMenuItem = menuItems.find((item) => item.id === activeMenuItemId) ?? null;

  const keepDraft = () => {
    const text = promptRef.current;
    const isEmpty = text.trim() === "" && imagesRef.current.length === 0;
    draft?.onChange(isEmpty ? null : { text, images: imagesRef.current });
  };

  const writePrompt = (text: string, nextCursor: number, expandedCursor: number) => {
    promptRef.current = text;
    keepDraft();
    setPrompt(text);
    setCursor(nextCursor);
    setTrigger(replyTrigger(text, expandedCursor));
  };

  const replacePrompt = (start: number, end: number, replacement: string) => {
    const next = replaceTextRange(promptRef.current, start, end, replacement);
    const nextCursor = collapseExpandedComposerCursor(next.text, next.cursor);
    writePrompt(next.text, nextCursor, next.cursor);
    window.requestAnimationFrame(() => {
      if (promptRef.current === next.text) editorRef.current?.focusAt(nextCursor);
    });
  };

  const activeTrigger = () => {
    const snapshot = editorRef.current?.readSnapshot();
    return snapshot
      ? { snapshot, trigger: resolveTrigger(snapshot.value, snapshot.expandedCursor) }
      : null;
  };

  const selectMenuItem = (item: ComposerCommandItem) => {
    if (item.type !== "skill" && item.type !== "provider-slash-command") return;
    const active = activeTrigger();
    if (!active?.trigger) return;
    const { snapshot } = active;
    const replacement = composerCommandItemText(item);
    const end = extendReplacementRangeForTrailingSpace(
      snapshot.value,
      active.trigger.rangeEnd,
      replacement,
    );
    if (snapshot.value !== promptRef.current) return;
    replacePrompt(active.trigger.rangeStart, end, replacement);
    setHighlightedItemId(null);
  };

  const nudgeHighlight = (key: "ArrowDown" | "ArrowUp") => {
    if (menuItems.length === 0) return;
    const index = menuItems.findIndex((item) => item.id === activeMenuItemId);
    const from = index >= 0 ? index : key === "ArrowDown" ? -1 : 0;
    const next =
      menuItems[(from + (key === "ArrowDown" ? 1 : -1) + menuItems.length) % menuItems.length];
    setHighlightedItemId(next?.id ?? null);
    setHighlightedSearchKey(menuSearchKey);
  };

  const addImages = (added: ComposerImageAttachment[]) => {
    if (unmountedRef.current) return [];
    imagesRef.current = [...imagesRef.current, ...added];
    setImages(imagesRef.current);
    keepDraft();
    return added.map((image) => image.id);
  };

  const removeImageFromReply = (imageId: string) => {
    const image = imagesRef.current.find((candidate) => candidate.id === imageId);
    if (!image) return;
    releaseAttachmentUpload(imageId);
    URL.revokeObjectURL(image.previewUrl);
    imagesRef.current = imagesRef.current.filter((candidate) => candidate.id !== imageId);
    setImages(imagesRef.current);
    keepDraft();
    const next = removeInlineContextReference(
      promptRef.current,
      toKindScopedComposerContextId("image", imageId),
    );
    if (next.prompt !== promptRef.current) {
      writePrompt(
        next.prompt,
        collapseExpandedComposerCursor(next.prompt, next.cursor),
        next.cursor,
      );
    }
  };

  const insertAttachmentReferences = (
    references: ReadonlyArray<ComposerContextReference>,
    selection?: { start: number; end: number },
  ) => {
    const edit = inlineContextReferenceReplacement(
      promptRef.current,
      selection ??
        editorRef.current?.readSelectionRange() ?? {
          start: promptRef.current.length,
          end: promptRef.current.length,
        },
      references,
    );
    replacePrompt(edit.start, edit.end, edit.text);
    return true;
  };

  const { addComposerAttachments, removeComposerImage } = useComposerAttachmentIntake({
    activeThreadId: thread.id,
    activePendingProgress: null,
    activePendingIsResponding: false,
    pendingUserInputs: [],
    supportsQuestionAttachments: false,
    isLiteralPendingAnswer: false,
    projectSelectionRequired: false,
    questionAttachmentTarget: null,
    attachmentTargetKey,
    attachmentDraftTarget: scopeThreadRef(environmentId, thread.id),
    fileStagingLimit: null,
    indirectUploadRoute: null,
    promptRef,
    composerImagesRef: imagesRef,
    composerFilesRef: noFilesRef,
    composerEditorRef: editorRef,
    isRevertingCheckpointRef: notRevertingRef,
    setThreadError: (_threadId, error) => {
      if (error !== null) showAttachError(m, error);
    },
    countReservedAttachments: () =>
      imagesRef.current.length + countPreparingComposerImages(attachmentTargetKey),
    addComposerImage: (image) => addImages([image]),
    addComposerImagesToDraft: addImages,
    addComposerFilesToDraft: () => ({ addedIds: [], committedIds: [] }),
    removeComposerImageFromDraft: removeImageFromReply,
    insertAttachmentReferences,
  });

  const addReplyFiles = (files: File[]) => {
    const accepted = files.filter((file) => classifyComposerAttachmentFile(file) !== "file");
    if (accepted.length < files.length) {
      showAttachError(
        m,
        m(msg("An Inbox reply takes images only. Open the thread to attach other files.")),
      );
    }
    return addComposerAttachments(accepted);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts server uploads for the reply's images once the environment advertises upload support
  useEffect(() => {
    if (!supportsAttachmentUploads) return;
    for (const image of images) startAttachmentUpload({ environmentId, image });
  }, [environmentId, images, supportsAttachmentUploads]);

  const keepsDraft = draft !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the Tiptap editor on open and releases unsent uploads and previews on close
  useEffect(() => {
    if (autoFocus) editorRef.current?.focusAtEnd();
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (keepsDraft) return;
      for (const image of imagesRef.current) {
        releaseAttachmentUpload(image.id);
        URL.revokeObjectURL(image.previewUrl);
      }
      imagesRef.current = [];
    };
  }, [autoFocus, editorRef, imagesRef, keepsDraft]);

  const lengthError = getComposerPromptLengthValidationMessage(prompt);
  const { hasSendableContent } = deriveComposerSendState({
    prompt,
    imageCount: images.length,
    terminalContexts: [],
  });
  const sendDisabledReason = isSending
    ? "Sending"
    : props.blockedReason != null
      ? props.blockedReason
      : preparingImages.length > 0
        ? "Images still preparing"
        : supportsAttachmentUploads
          ? attachmentUploadBlockReason({
              imageIds: images.map((image) => image.id),
              uploadsByImageId,
              environmentId,
            })
          : null;
  const canSend = sendDisabledReason === null && lengthError === null && hasSendableContent;

  const send = async () => {
    if (!canSend) return;
    const messageText = promptRef.current.trim();
    const sentImages = imagesRef.current;
    const sent: ReplyDraft = { text: promptRef.current, images: sentImages };
    const providerState = providerEntry
      ? getComposerProviderState({
          provider: providerEntry.driverKind,
          model: thread.modelSelection.model,
          models: providerEntry.models,
          modelOptions: thread.modelSelection.options,
          promptInjectionState: getComposerPromptInjectionState(messageText),
        })
      : null;
    const text = providerEntry
      ? formatOutgoingPrompt({
          provider: providerEntry.driverKind,
          model: thread.modelSelection.model,
          models: providerEntry.models,
          effort: providerState?.promptEffort ?? null,
          text: messageText || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
        })
      : messageText || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT;
    setIsSending(true);
    let attachments: ChatAttachment[];
    try {
      attachments = await prepareTurnAttachments({
        environmentId,
        attachments: sentImages,
        usesAttachmentUploads: supportsAttachmentUploads,
        draftTarget: scopeThreadRef(environmentId, thread.id),
      });
    } catch (error) {
      setIsSending(false);
      toastManager.add({
        type: "error",
        title: m(msg("Reply not sent")),
        description:
          error instanceof Error ? error.message : m(msg("The images could not be prepared.")),
      });
      return;
    }
    // A reply cancelled while its images were read must not go out.
    if (unmountedRef.current) return;
    const ids = boundAttachmentIds(attachments, sentImages);
    const context =
      buildMessageContext({
        terminalContexts: [],
        reviewComments: [],
        previewAnnotations: [],
        attachments: sentImages.map((attachment, index) => ({
          attachment,
          attachmentId: ids[index] ?? attachment.id,
        })),
      }) ?? null;
    // The sent uploads now belong to the message, so the unmount cleanup must not release them.
    for (const image of sentImages) URL.revokeObjectURL(image.previewUrl);
    imagesRef.current = [];
    setImages([]);
    writePrompt("", 0, 0);
    setIsSending(false);
    props.onSend({
      text,
      context,
      attachments,
      ...(draft === undefined
        ? {}
        : {
            onNotSent: () =>
              draft.onReturn({
                ...sent,
                images: sent.images.map((image) => ({
                  ...image,
                  previewUrl: URL.createObjectURL(image.file),
                })),
              }),
          }),
    });
  };

  const onCommandKey = (key: string, event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return false;
    const active = activeTrigger();
    const menuActive = trigger !== null || Boolean(active?.trigger);
    if (key === "Escape") {
      if (menuActive) {
        dismissTrigger(active?.trigger ?? trigger);
        return true;
      }
      props.onCancel();
      return true;
    }
    if (menuActive) {
      if ((key === "ArrowDown" || key === "ArrowUp") && menuItems.length > 0) {
        nudgeHighlight(key);
        return true;
      }
      const selected = activeMenuItem ?? menuItems[0];
      if ((key === "Enter" || key === "Tab") && selected && !event.shiftKey) {
        selectMenuItem(selected);
        return true;
      }
    }
    if (key === "Enter" && !event.shiftKey) {
      void send();
      return true;
    }
    return false;
  };

  const onPaste = (event: React.ClipboardEvent<HTMLElement>) => {
    const { files } = splitTransferredFiles(event.clipboardData);
    const plainText = event.clipboardData.getData("text/plain");
    if (files.length === 0 || !shouldHandleComposerAttachmentPaste({ files, plainText })) return;
    event.preventDefault();
    event.stopPropagation();
    void addReplyFiles(files);
  };

  const dropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: setIsDragOver,
    addFiles: (files) => void addReplyFiles(files),
    addFolders: () =>
      showAttachError(
        m,
        m(msg("An Inbox reply takes images only. Open the thread to add a folder.")),
      ),
  });

  const contextActions = {
    environmentId: null,
    expandImage: (imageId: string) => {
      setExpandedImage(buildExpandedImagePreview(images, imageId));
    },
    expandVideo: () => {},
    openFile: () => {},
    openMention: () => {},
    openPullRequest: () => {},
  };

  return (
    <>
      <ComposerAttachInput
        ref={attachInputRef}
        onPickFiles={(files) => {
          void addReplyFiles(files).then(() => editorRef.current?.focusAtEnd());
        }}
      />
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          <div ref={surfaceRef} className={composerMainSurfaceClassName()}>
            <div
              className={cn(
                "rounded-2xl transition-[background-color] duration-200",
                isDragOver && "bg-accent/45 ring-1 ring-inset ring-primary/70",
              )}
              onDragEnter={dropHandlers.onDragEnter}
              onDragOver={dropHandlers.onDragOver}
              onDragLeave={dropHandlers.onDragLeave}
              onDrop={dropHandlers.onDrop}
            >
              <div ref={setMenuAnchor} className="relative px-4 pt-3.5 pb-2">
                {trigger ? (
                  <ComposerCommandMenuLayer anchor={menuAnchor}>
                    <ComposerCommandMenu
                      listId={suggestionListId}
                      composerFormRef={surfaceRef}
                      items={menuItems}
                      resolvedTheme={resolvedTheme}
                      isLoading={menu.isLoading}
                      triggerKind={trigger.kind}
                      emptyStateText={menu.emptyState}
                      activeItemId={activeMenuItem?.id ?? null}
                      onHighlightedItemChange={(itemId) => {
                        setHighlightedItemId(itemId);
                        setHighlightedSearchKey(menuSearchKey);
                      }}
                      onSelect={selectMenuItem}
                      onDismiss={() => dismissTrigger(trigger)}
                    />
                  </ComposerCommandMenuLayer>
                ) : null}
                {images.length > 0 || preparingImages.length > 0 ? (
                  <ComposerAttachmentMediaRow
                    images={images}
                    expandedImages={images}
                    preparingImages={preparingImages}
                    videos={[]}
                    pendingSnapShotAnimations={[]}
                    pendingSnapShotIds={NO_IDS}
                    uncommittedSnapShotIds={NO_IDS}
                    nonPersistedImageIds={NO_IDS}
                    snapShotAnimations={false}
                    supportsAttachmentUploads={supportsAttachmentUploads}
                    maxFileAttachmentBytes={null}
                    environmentId={environmentId}
                    attachmentDraftTarget={scopeThreadRef(environmentId, thread.id)}
                    canOperateThread
                    onExpandImage={setExpandedImage}
                    onFileOpen={() => {}}
                    onRemoveImage={removeComposerImage}
                    onRemoveFile={() => {}}
                    onCopySnapshot={() => Promise.resolve()}
                  />
                ) : null}
                <ComposerContextActionsContext value={contextActions}>
                  <ComposerPromptEditorTiptap
                    editorRef={editorRef}
                    ariaLabel={props.label ?? gt`Reply`}
                    placeholder={
                      props.placeholder ??
                      (props.label === undefined ? gt`Reply…` : `${props.label}…`)
                    }
                    value={prompt}
                    cursor={cursor}
                    richTextEnabled={settings.composerRichTextEnabled}
                    contextRecords={composerContextRecordsFromDraft({
                      terminalContexts: [],
                      images,
                      uploadsByImageId,
                    })}
                    skills={skills}
                    disabled={false}
                    suggestionListId={suggestionListId}
                    activeSuggestionId={
                      trigger && activeMenuItem
                        ? composerSuggestionOptionId(suggestionListId, activeMenuItem.id)
                        : undefined
                    }
                    onChange={(nextValue, nextCursor, expandedCursor, adjacentToChip) => {
                      refreshSkillsOnTyping();
                      promptRef.current = nextValue;
                      keepDraft();
                      setPrompt(nextValue);
                      setCursor(nextCursor);
                      setTrigger(adjacentToChip ? null : replyTrigger(nextValue, expandedCursor));
                    }}
                    onCommandKeyDown={onCommandKey}
                    onPaste={onPaste}
                  />
                </ComposerContextActionsContext>
              </div>
              <ComposerPromptLengthValidation
                message={lengthError ?? (hasSendableContent ? (props.blockedReason ?? null) : null)}
              />
              <div className="@container flex flex-wrap items-center gap-x-1 gap-y-2 px-2.5 pb-2.5">
                <ComposerAttachButton onOpenPicker={() => attachInputRef.current?.click()} />
                {props.controls}
                <div className="ml-auto flex items-center gap-1.5">
                  {props.alarm ? (
                    <ComposerAlarmButton
                      threadRef={scopeThreadRef(environmentId, thread.id)}
                      disabledReason={
                        props.alarm.disabledReason ??
                        (images.length > 0 || preparingImages.length > 0
                          ? gt`Alarms send text only`
                          : prompt.trim() === ""
                            ? gt`Type the message the alarm sends`
                            : null)
                      }
                      readText={() => promptRef.current}
                      onArmed={(text) => {
                        // Text typed while the alarm was being set stays.
                        if (promptRef.current === text) writePrompt("", 0, 0);
                        props.alarm?.onArmed?.();
                      }}
                    />
                  ) : (
                    <Button size="sm" variant="ghost" onClick={props.onCancel}>
                      <T>Cancel</T>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    disabled={!canSend}
                    title={sendDisabledReason ?? lengthError ?? undefined}
                    onClick={() => void send()}
                  >
                    <T>Send</T>
                    <span className="@max-[26rem]:hidden">
                      <Kbd>↵</Kbd>
                    </span>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
      {expandedImage ? (
        <ExpandedImageDialog preview={expandedImage} onClose={() => setExpandedImage(null)} />
      ) : null}
    </>
  );
}
