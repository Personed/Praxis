import type { QueuedPromptItem } from "../../../../shared/contracts";

/** One line of what the user typed: whitespace collapsed, truncated by CSS. */
export function queuedPromptPreview(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Accessible name and tooltip of a context token's hover close button. */
export function contextTokenRemoveLabel(label: string): string {
  return `Remove ${label}`;
}

/** Image-count suffix of a queued row; zero images show nothing. */
export function queuedAttachmentsLabel(count: number): string | undefined {
  return count ? `${count} ${count === 1 ? "image" : "images"}` : undefined;
}

export type QueuedPromptRow = {
  id: string;
  content: string;
  attachments: number;
  attachmentsLabel?: string;
  removeLabel: string;
  reorderLabel: string;
  moreActionsLabel: string;
};

/** Queue rows in arrival order, or `null` when the strip must not render. */
export function queuedPromptRows(items: readonly QueuedPromptItem[]): QueuedPromptRow[] | null {
  if (items.length === 0) return null;
  return items.map((item) => {
    const content = queuedPromptPreview(item.text);
    const attachmentsLabel = queuedAttachmentsLabel(item.imageCount);
    return {
      id: item.id,
      content,
      attachments: item.imageCount,
      ...(attachmentsLabel ? { attachmentsLabel } : {}),
      removeLabel: `Remove queued message: ${content}`,
      reorderLabel: `Reorder message: ${content}`,
      moreActionsLabel: `Mais ações para: ${content}`,
    };
  });
}
