import type { QueuedPromptItem } from "../../shared/contracts";

export type QueueDelivery = QueuedPromptItem["delivery"];
export type PromptQueueEntryState = "pending" | "capturing" | "queued";

export type PromptQueueLedgerEntry<P, M extends object> = {
  item: QueuedPromptItem;
  payload: P;
  state: PromptQueueEntryState;
  message?: M;
  /** Lets the next queued prompt start once this one is in pi's hands. */
  release?: () => void;
};

/**
 * pi-independent prompt queue ledger. `PromptQueue` owns pi's private queue
 * arrays and async turn serialization; this class owns only entry identity,
 * state transitions, visible ordering and snapshot notifications. Message
 * values are opaque and compared by identity (`===`/equality), never by text.
 */
export class PromptQueueLedger<P, M extends object> {
  private entries: Array<PromptQueueLedgerEntry<P, M>> = [];
  private capturing: PromptQueueLedgerEntry<P, M> | undefined;

  constructor(private readonly onChange: (items: QueuedPromptItem[]) => void) {}

  /** Visible queue, in arrival order. */
  items(): QueuedPromptItem[] {
    return this.entries.map((entry) => ({ ...entry.item }));
  }

  has(id: string): boolean {
    return this.entries.some((entry) => entry.item.id === id);
  }

  /** Show a prompt in the queue the moment it arrives (before pi has it). */
  add(item: QueuedPromptItem, payload: P): void {
    if (this.has(item.id)) throw new Error(`Queued prompt ${item.id} already exists.`);
    this.entries.push({ item: { ...item }, payload, state: "pending" });
    this.notify();
  }

  find(id: string): PromptQueueLedgerEntry<P, M> | undefined {
    return this.entries.find((candidate) => candidate.item.id === id);
  }

  includes(entry: PromptQueueLedgerEntry<P, M>): boolean {
    return this.entries.includes(entry);
  }

  isCapturing(entry: PromptQueueLedgerEntry<P, M>): boolean {
    return entry.state === "capturing";
  }

  beginCapture(entry: PromptQueueLedgerEntry<P, M>, release: () => void): void {
    entry.state = "capturing";
    entry.release = release;
    this.capturing = entry;
  }

  endCapture(entry: PromptQueueLedgerEntry<P, M>): void {
    if (this.capturing === entry) this.capturing = undefined;
  }

  /** Mark pi's enqueued object for the prompt currently being handed off. */
  capture(delivery: QueueDelivery, message: unknown): boolean {
    const entry = this.capturing;
    if (!entry || entry.message || entry.item.delivery !== delivery) return false;
    if (typeof message !== "object" || message === null) return false;
    entry.message = message as M;
    entry.state = "queued";
    entry.release?.();
    return true;
  }

  /**
   * Remove one queued prompt by id. `removeQueued` performs the host queue
   * splice for a queued entry and returns whether the exact message object was
   * still held there. Pending entries never reach that callback.
   */
  removeWith(id: string, removeQueued: (entry: PromptQueueLedgerEntry<P, M>) => boolean): boolean {
    const entry = this.find(id);
    if (!entry) return false;
    if (entry.state === "capturing") return false;
    if (entry.state === "queued" && !removeQueued(entry)) return false;
    this.drop(entry);
    return true;
  }

  /**
   * pi is about to show a user message (its `message_start`). Returns the
   * payload of the queued prompt that message delivers, if any.
   */
  consume(message: unknown): P | undefined {
    if ((message as { role?: unknown } | undefined)?.role !== "user") return undefined;
    let entry = this.entries.find(
      (candidate) => candidate.state === "queued" && candidate.message === message,
    );
    // pi skipped the queue (the turn ended before the hand-off) and is sending
    // the prompt being delivered right now as a fresh turn.
    if (!entry && this.capturing && !this.capturing.message) entry = this.capturing;
    if (!entry) return undefined;
    // Claimed while pi still runs its prompt() as a fresh turn: let the next
    // queued prompt go, and stop deliver() from reporting it a second time.
    entry.state = "queued";
    entry.release?.();
    this.drop(entry);
    return entry.payload;
  }

  /** After pi's turn ends: forget entries pi no longer holds (nothing to send). */
  reconcile(isHeld: (message: M) => boolean): void {
    const before = this.entries.length;
    this.entries = this.entries.filter(
      (entry) => entry.state !== "queued" || (entry.message !== undefined && isHeld(entry.message)),
    );
    if (this.entries.length !== before) this.notify();
  }

  /**
   * Stop: hand back every prompt still waiting, in arrival order, and forget
   * them. The caller clears pi's own queues; entries not yet handed to pi
   * never reach it (delivery sees them gone).
   */
  drain(): P[] {
    const payloads = this.entries.map((entry) => entry.payload);
    this.clear();
    return payloads;
  }

  /** Forget everything (session disposed); returns whether anything was shown. */
  clear(): boolean {
    const had = this.entries.length > 0;
    this.entries = [];
    this.capturing = undefined;
    if (had) this.notify();
    return had;
  }

  drop(entry: PromptQueueLedgerEntry<P, M>): void {
    const index = this.entries.indexOf(entry);
    if (index === -1) return;
    this.entries.splice(index, 1);
    this.notify();
  }

  private notify(): void {
    this.onChange(this.items());
  }
}
