import type { ContextItem } from "../../../../shared/contracts";

export function contextItemKey(item: ContextItem): string {
  if (item.type === "file") {
    return `file:${item.path}:${item.range?.fromLine ?? ""}:${item.range?.toLine ?? ""}`;
  }
  if (item.type === "folder") {
    return `folder:${item.path}`;
  }

  if (item.type === "doc") {
    return `doc:${item.docId}`;
  }

  if (item.type === "terminal") {
    return `terminal:${item.terminalId}:${item.range?.fromLine ?? ""}:${item.range?.toLine ?? ""}`;
  }

  if (item.type === "git-diff") {
    return `git-diff:${item.mode}:${item.base ?? ""}`;
  }

  if (item.type === "recent-changes") {
    return `recent-changes:${item.limit ?? ""}`;
  }

  if (item.type === "search") {
    return `search:${item.query}`;
  }

  if (item.type === "design-element") {
    return `design-element:${item.element.id}`;
  }

  if (item.type === "design-annotation") {
    return `design-annotation:${item.annotation.id}`;
  }

  if (item.type === "excerpt") {
    return `excerpt:${item.path}:${item.locator ?? ""}:${item.text}`;
  }

  return item.type;
}
