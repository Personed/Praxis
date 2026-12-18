import type { ReviewDeliveryResult } from "../../shared/review-delivery";

type ChildTask = {
  parentSessionId: string;
  task: string;
  status: "running" | "completed" | "error";
  output?: string;
  reviewResult?: ReviewDeliveryResult;
  controller?: AbortController;
};

/** The in-memory reservation exists before the child has a database row. */
export class BackgroundChildTasks extends Map<string, ChildTask> {
  private listeners = new Set<(id: string) => void>();

  activeCount(parentId: string, persistedBusy: string[]): number {
    const ids = new Set(persistedBusy);
    for (const [id, task] of this) {
      if (task.parentSessionId === parentId && task.status === "running") ids.add(id);
    }
    return ids.size;
  }

  reserve(id: string, parentSessionId: string, task: string): AbortSignal {
    const controller = new AbortController();
    this.set(id, { parentSessionId, task, status: "running", controller });
    return controller.signal;
  }

  override set(id: string, task: ChildTask): this {
    super.set(id, task);
    if (task.status !== "running") this.notify(id);
    return this;
  }

  override delete(id: string): boolean {
    const task = this.get(id);
    if (!super.delete(id)) return false;
    task?.controller?.abort();
    this.notify(id);
    return true;
  }

  private notify(id: string): void {
    for (const listener of this.listeners) listener(id);
  }

  // The timer also reconciles sessions owned by a previous runtime.
  waitForChange(ids: ReadonlySet<string>, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        this.listeners.delete(listener);
        signal?.removeEventListener("abort", finish);
        if (signal?.aborted) reject(new Error("Wait aborted."));
        else resolve();
      };
      const listener = (id: string) => {
        if (ids.has(id)) finish();
      };
      const timer = setTimeout(finish, timeoutMs);
      timer.unref?.();
      this.listeners.add(listener);
      signal?.addEventListener("abort", finish, { once: true });
      if (signal?.aborted) finish();
    });
  }
}
