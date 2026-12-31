import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";

import { answerRpc, ENVIRONMENT_ID } from "../../../test/fakeEnvironment";
import type { ComposerImageAttachment } from "../../composerDraftStore";
import { useAttachmentUploadStore } from "../../lib/attachmentUploadQueue";

const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

export function pictureFile(name: string): File {
  const bytes = Uint8Array.from(atob(PIXEL), (char) => char.charCodeAt(0));
  return new File([bytes], name, { type: "image/png" });
}

/** A picture in a box whose upload is done. The server knows it as `upload-<name>`. */
export function uploadedPicture(name: string): ComposerImageAttachment {
  const file = pictureFile(`${name}.png`);
  useAttachmentUploadStore.setState(({ uploadsByImageId }) => ({
    uploadsByImageId: {
      ...uploadsByImageId,
      [name]: {
        status: "ready",
        environmentId: ENVIRONMENT_ID,
        attachmentId: `upload-${name}`,
      },
    },
  }));
  return {
    type: "image",
    id: name,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    previewUrl: URL.createObjectURL(file),
    file,
  };
}

/** The server still has each uploaded picture. */
export const serveUploads = () =>
  answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/api/assets/token/picture.png", expiresAt: 4_102_444_800_000 }),
  );
