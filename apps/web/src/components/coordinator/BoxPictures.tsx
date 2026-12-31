// oxlint-disable t3code/no-untranslated-copy -- fork-only screens are English only
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRef, useState } from "react";

import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import {
  releaseAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { attachmentUploadBlockReason } from "../../lib/attachmentUploadState";
import { ComposerAttachmentMediaRow } from "../chat/ComposerAttachmentStrip";
import { classifyComposerAttachmentFile } from "../chat/composerAttachmentFiles";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import {
  countPreparingComposerImages,
  usePreparingComposerImages,
} from "../chat/preparingComposerImages";
import { useComposerAttachmentIntake } from "../chat/useComposerAttachmentIntake";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import { toastManager } from "../ui/toast";
import { coordinatorBoxTarget, useCoordinatorUi } from "./coordinatorUi";

const KEY = "coordinator-box";
const NONE: ReadonlyArray<never> = [];
const NO_FILES: { current: ComposerFileAttachment[] } = { current: [] };
const NOT_REVERTING = { current: false };
// The dock and the coordinator's card show the same box, so its pictures live in the store.
const IMAGES = {
  get current(): ComposerImageAttachment[] {
    return [...useCoordinatorUi.getState().chatImages];
  },
};

const tellNotAdded = (description: string) =>
  toastManager.add({ type: "error", title: "Picture not added", description });

/** The pictures in the coordinator's box, and why they hold the message back. */
export function useBoxPictures(environmentId: EnvironmentId | null) {
  const images = useCoordinatorUi((state) => state.chatImages);
  const preparing = usePreparingComposerImages(KEY);
  const uploadsByImageId = useAttachmentUploadStore((state) => state.uploadsByImageId);
  const target = environmentId === null ? null : coordinatorBoxTarget(environmentId);
  const noText = useRef("");
  const noEditor = useRef<ComposerPromptEditorHandle>(null);

  const add = (added: ComposerImageAttachment[]) => {
    if (environmentId === null) return [];
    useCoordinatorUi.setState(({ chatImages }) => ({ chatImages: [...chatImages, ...added] }));
    for (const image of added) startAttachmentUpload({ environmentId, image });
    return added.map(({ id }) => id);
  };
  const { addComposerAttachments, removeComposerImage } = useComposerAttachmentIntake({
    activeThreadId: target?.threadId ?? null,
    activePendingProgress: null,
    activePendingIsResponding: false,
    pendingUserInputs: [],
    supportsQuestionAttachments: false,
    isLiteralPendingAnswer: false,
    projectSelectionRequired: false,
    questionAttachmentTarget: null,
    attachmentTargetKey: KEY,
    attachmentDraftTarget: target!,
    fileStagingLimit: null,
    indirectUploadRoute: null,
    promptRef: noText,
    composerImagesRef: IMAGES,
    composerFilesRef: NO_FILES,
    composerEditorRef: noEditor,
    isRevertingCheckpointRef: NOT_REVERTING,
    setThreadError: (_threadId, error) => {
      if (error !== null) tellNotAdded(error);
    },
    countReservedAttachments: () => IMAGES.current.length + countPreparingComposerImages(KEY),
    addComposerImage: (image) => add([image]),
    addComposerImagesToDraft: add,
    addComposerFilesToDraft: () => ({ addedIds: [], committedIds: [] }),
    removeComposerImageFromDraft: (id) => {
      const image = IMAGES.current.find((candidate) => candidate.id === id);
      if (image === undefined) return;
      releaseAttachmentUpload(id);
      URL.revokeObjectURL(image.previewUrl);
      useCoordinatorUi.setState(({ chatImages }) => ({
        chatImages: chatImages.filter((candidate) => candidate.id !== id),
      }));
    },
    insertAttachmentReferences: () => false,
  });

  return {
    images,
    preparing,
    remove: removeComposerImage,
    addFiles: (files: File[]) => {
      const pictures = files.filter((file) => classifyComposerAttachmentFile(file) !== "file");
      if (pictures.length < files.length) tellNotAdded("The coordinator takes pictures only.");
      return addComposerAttachments(pictures, { skipImageInlineChip: true });
    },
    blockedReason:
      environmentId === null || preparing.length > 0
        ? "The picture is not ready yet"
        : attachmentUploadBlockReason({
            imageIds: images.map(({ id }) => id),
            uploadsByImageId,
            environmentId,
          }),
  };
}

export function BoxPictures(props: {
  readonly environmentId: EnvironmentId;
  readonly pictures: ReturnType<typeof useBoxPictures>;
}) {
  const { environmentId } = props;
  const { images, preparing, remove } = props.pictures;
  const [shown, setShown] = useState<ExpandedImagePreview | null>(null);
  return (
    <>
      {images.length > 0 || preparing.length > 0 ? (
        <ComposerAttachmentMediaRow
          images={images}
          expandedImages={images}
          preparingImages={preparing}
          videos={NONE}
          pendingSnapShotAnimations={NONE}
          pendingSnapShotIds={NONE}
          uncommittedSnapShotIds={NONE}
          nonPersistedImageIds={NONE}
          snapShotAnimations={false}
          supportsAttachmentUploads
          maxFileAttachmentBytes={null}
          environmentId={environmentId}
          attachmentDraftTarget={coordinatorBoxTarget(environmentId)}
          canOperateThread
          onExpandImage={setShown}
          onFileOpen={() => undefined}
          onRemoveImage={remove}
          onRemoveFile={() => undefined}
          onCopySnapshot={() => Promise.resolve()}
        />
      ) : null}
      {shown === null ? null : (
        <ExpandedImageDialog preview={shown} onClose={() => setShown(null)} />
      )}
    </>
  );
}
