import type { QueuedPromptItem } from "../../../../shared/contracts";
import { MessageQueue } from "../../components/conversation/message-queue";
import { queuedPromptRows } from "./composerChromeModel";

export { queuedPromptPreview } from "./composerChromeModel";

/** Show the runtime queue above the composer in arrival order. */
export function QueuedPromptStrip({
  items,
  onRemove,
}: {
  items: QueuedPromptItem[];
  onRemove(id: string): void;
}) {
  const rows = queuedPromptRows(items);
  if (!rows) return null;
  return (
    <MessageQueue
      items={rows.map((row) => ({
        id: row.id,
        content: row.content,
        attachments: row.attachments,
      }))}
      onRemove={onRemove}
    />
  );
}
