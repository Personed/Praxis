import type { PromptImageAttachment } from "../../../../shared/contracts";

export type ComposerImage = {
  id: string;
  name: string;
  mimeType: string;
  /** Full data: URL — drives <img> previews directly. */
  dataUrl: string;
};

/** Mirrors what vision models accept; anything else is silently ignored. */
export const COMPOSER_IMAGE_MIME_TYPES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];
export const MAX_COMPOSER_IMAGES = 6;
export const MAX_COMPOSER_IMAGE_BYTES = 10 * 1024 * 1024;

const EXTENSION = /\.[a-z0-9]+$/i;

/** Whether a pasted or dropped file is kept as a composer image. */
export function isAcceptedComposerImageFile(file: { type: string; size: number }): boolean {
  return COMPOSER_IMAGE_MIME_TYPES.includes(file.type) && file.size <= MAX_COMPOSER_IMAGE_BYTES;
}

export function composerImageFileName(name: string): string {
  return name || "image";
}

/** Appends newly read images, keeping at most {@link MAX_COMPOSER_IMAGES}. */
export function appendComposerImages(
  current: readonly ComposerImage[],
  accepted: readonly ComposerImage[],
): ComposerImage[] {
  return [...current, ...accepted].slice(0, MAX_COMPOSER_IMAGES);
}

export function removeComposerImage(
  current: readonly ComposerImage[],
  id: string,
): ComposerImage[] {
  return current.filter((image) => image.id !== id);
}

/** Edited images are re-encoded as PNG, so their extension becomes `.png`. */
export function editedComposerImageName(name: string): string {
  return EXTENSION.test(name) ? name.replace(EXTENSION, ".png") : `${name}.png`;
}

export function updateComposerImage(
  current: readonly ComposerImage[],
  id: string,
  dataUrl: string,
  mimeType = "image/png",
): ComposerImage[] {
  return current.map((image) =>
    image.id === id
      ? { ...image, dataUrl, mimeType, name: editedComposerImageName(image.name) }
      : image,
  );
}

/** data:image/png;base64,XXXX → XXXX */
export function composerImageDataUrlPayload(dataUrl: string): string {
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

export function composerImagesToAttachments(
  images: readonly ComposerImage[],
): PromptImageAttachment[] {
  return images.map((image) => ({
    type: "image",
    data: composerImageDataUrlPayload(image.dataUrl),
    mimeType: image.mimeType,
    name: image.name,
  }));
}
