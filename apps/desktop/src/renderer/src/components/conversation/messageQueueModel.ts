export type QueuedMessageStatus = "queued" | "sending";

export type QueuedMessageView = {
  id: string;
  content: string;
  attachments?: number | undefined;
  status?: QueuedMessageStatus | undefined;
};

export type QueuedMessageLabels = {
  removeLabel: string;
  reorderLabel: string;
  moreActionsLabel: string;
};

export type MessageQueueRow = QueuedMessageLabels & {
  id: string;
  content: string;
  attachmentsLabel?: string;
  sending: boolean;
  sendLabel: string;
  moveToTopDisabled: boolean;
};

export const MESSAGE_QUEUE_EMPTY_LABEL = "Nenhuma mensagem na fila.";

/** Image-count suffix of a queued row; zero images show nothing. */
export function queuedAttachmentsLabel(count: number): string | undefined {
  return count ? `${count} ${count === 1 ? "image" : "images"}` : undefined;
}

/** Accessible names of a queued row's reorder, remove and more-actions controls. */
export function queuedMessageLabels(content: string): QueuedMessageLabels {
  return {
    removeLabel: `Remove queued message: ${content}`,
    reorderLabel: `Reorder message: ${content}`,
    moreActionsLabel: `Mais ações para: ${content}`,
  };
}

/** Rendered copy and control state of each `MessageQueue` row. */
export function messageQueueRows(items: readonly QueuedMessageView[]): MessageQueueRow[] {
  return items.map((item, index) => {
    const attachmentsLabel = queuedAttachmentsLabel(item.attachments ?? 0);
    const sending = item.status === "sending";
    return {
      id: item.id,
      content: item.content,
      ...(attachmentsLabel ? { attachmentsLabel } : {}),
      ...queuedMessageLabels(item.content),
      sending,
      sendLabel: sending ? "Enviando…" : "Enviar agora",
      moveToTopDisabled: index === 0,
    };
  });
}

/** Keyboard reorder: swap the row at `index` with its neighbour, or `null` at an edge. */
export function moveQueuedMessage<T>(
  items: readonly T[],
  index: number,
  direction: number,
): T[] | null {
  const target = index + direction;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return null;
  const next = [...items];
  const moved = next[index] as T;
  next[index] = next[target] as T;
  next[target] = moved;
  return next;
}
