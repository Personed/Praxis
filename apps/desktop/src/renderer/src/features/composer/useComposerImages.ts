import { useCallback, useState } from "react";
import type { PromptImageAttachment } from "../../../../shared/contracts";
import {
  appendComposerImages,
  type ComposerImage,
  composerImageFileName,
  composerImagesToAttachments,
  isAcceptedComposerImageFile,
  removeComposerImage,
  updateComposerImage,
} from "./composerImagesModel";

export type { ComposerImage } from "./composerImagesModel";
export { MAX_COMPOSER_IMAGES } from "./composerImagesModel";

export type ComposerImageUpdate = ComposerImage[] | ((current: ComposerImage[]) => ComposerImage[]);

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read image."));
    reader.readAsDataURL(file);
  });
}

/**
 * Image attachment state for the composer: accepts pasted or dropped files,
 * keeps lightweight previews, and serializes to prompt attachments on send.
 */
export function useComposerImages(options?: {
  images?: ComposerImage[];
  onImagesChange?: (update: ComposerImageUpdate) => void;
}) {
  const [uncontrolledImages, setUncontrolledImages] = useState<ComposerImage[]>([]);
  const images = options?.images ?? uncontrolledImages;
  const setImages = options?.onImagesChange ?? setUncontrolledImages;

  const addFiles = useCallback(
    async (files: Iterable<File>) => {
      const accepted: ComposerImage[] = [];
      for (const file of files) {
        if (!isAcceptedComposerImageFile(file)) {
          continue;
        }
        accepted.push({
          id: crypto.randomUUID(),
          name: composerImageFileName(file.name),
          mimeType: file.type,
          dataUrl: await readAsDataUrl(file),
        });
      }
      if (accepted.length > 0) {
        setImages((current) => appendComposerImages(current, accepted));
      }
      return accepted.length;
    },
    [setImages],
  );

  const removeImage = useCallback(
    (id: string) => {
      setImages((current) => removeComposerImage(current, id));
    },
    [setImages],
  );

  const updateImage = useCallback(
    (id: string, dataUrl: string, mimeType = "image/png") => {
      setImages((current) => updateComposerImage(current, id, dataUrl, mimeType));
    },
    [setImages],
  );

  const clearImages = useCallback(() => setImages([]), [setImages]);

  const toAttachments = useCallback(
    (): PromptImageAttachment[] => composerImagesToAttachments(images),
    [images],
  );

  return { addFiles, clearImages, images, removeImage, toAttachments, updateImage };
}
