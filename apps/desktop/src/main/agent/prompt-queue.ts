/*
 * PI VERSION PIN: written against @earendil-works/pi-coding-agent 0.80.6
 * (pinned in apps/desktop/package.json). PromptQueue reads and splices pi's
 * PRIVATE fields `agent.steeringQueue.messages` and
 * `agent.followUpQueue.messages`. Upgrading pi therefore requires running
 * `src/main/agent/prompt-queue.test.ts` (including the "real pi session"
 * suites) against the new version before merge.
 */
import type { QueuedPromptItem } from "../../shared/contracts";
import { PromptQueueLedger, type PromptQueueLedgerEntry } from "./prompt-queue-ledger";

/**
 * Modus-side ledger for prompts queued into a streaming pi turn (#271).
 *
 * pi keeps queued steer/follow-up messages in two FIFO queues on its `Agent`
 * and only exposes "clear everything". The visible queue strip needs per-item
 * identity, so every queued prompt gets a stable id here, minted in the main
 * process when the prompt arrives. The id travels to the renderer in
 * `queue.snapshot` events and is the only handle `agent:queue-remove` accepts.
 *
 * Mapping an id to pi's queue is done by object identity, never by position or
 * text: when pi enqueues the message (`agent.steer` / `agent.followUp`) the
 * ledger records the exact message object, and pi's `message_start` for that
 * same object marks it consumed. Removal splices that object out of pi's queue
 * synchronously, so it cannot interleave with pi draining the queue. A message
 * pi already drained (in flight, before its `message_start`) is no longer in
 * the queue; removing it is refused and it is delivered normally.
 *
 * pi's queue arrays are private in its types. The shape is checked once per
 * session; if a pi upgrade changes it, `attach` returns undefined and the
 * runtime falls back to the pre-strip behaviour (message shown in chat at
 * enqueue time, no remove).
 */

type PendingMessageQueue = { messages: unknown[] };

type QueueAgent = {
  steer(message: unknown): void;
  followUp(message: unknown): void;
  steeringQueue: PendingMessageQueue;
  followUpQueue: PendingMessageQueue;
};

/** The parts of pi's AgentSession the ledger touches. */
export type PromptQueueSession = {
  agent?: unknown;
  getSteeringMessages?: () => readonly string[];
  getFollowUpMessages?: () => readonly string[];
};

export type PromptQueueRemoveResult = { removed: boolean };

function isPendingQueue(value: unknown): value is PendingMessageQueue {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { messages?: unknown }).messages)
  );
}

function asQueueAgent(agent: unknown): QueueAgent | undefined {
  if (typeof agent !== "object" || agent === null) return undefined;
  const candidate = agent as Partial<QueueAgent>;
  if (typeof candidate.steer !== "function" || typeof candidate.followUp !== "function") {
    return undefined;
  }
  // pi-agent-core declares these `private readonly`; they are plain fields at runtime.
  if (!isPendingQueue(candidate.steeringQueue) || !isPendingQueue(candidate.followUpQueue)) {
    return undefined;
  }
  return candidate as QueueAgent;
}

/** Same text pi uses to match a user message against its display queues. */
function userMessageText(message: unknown): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (part): part is { type: "text"; text: string } =>
        typeof part === "object" &&
        part !== null &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string",
    )
    .map((part) => part.text)
    .join("");
}

export class PromptQueue<P> {
  private readonly ledger: PromptQueueLedger<P, object>;
  private chain: Promise<void> = Promise.resolve();

  private constructor(
    private readonly agent: QueueAgent,
    private readonly session: PromptQueueSession,
    onChange: (items: QueuedPromptItem[]) => void,
  ) {
    this.ledger = new PromptQueueLedger<P, object>(onChange);
    const steer = agent.steer.bind(agent);
    const followUp = agent.followUp.bind(agent);
    agent.steer = (message: unknown) => {
      this.ledger.capture("steer", message);
      steer(message);
    };
    agent.followUp = (message: unknown) => {
      this.ledger.capture("follow-up", message);
      followUp(message);
    };
  }

  /** Attach a ledger to a pi session, or undefined when pi's queue shape is unknown. */
  static attach<P>(
    session: PromptQueueSession,
    onChange: (items: QueuedPromptItem[]) => void,
  ): PromptQueue<P> | undefined {
    const agent = asQueueAgent(session.agent);
    return agent ? new PromptQueue<P>(agent, session, onChange) : undefined;
  }

  /** Visible queue, in arrival order. */
  items(): QueuedPromptItem[] {
    return this.ledger.items();
  }

  has(id: string): boolean {
    return this.ledger.has(id);
  }

  /** Show a prompt in the queue the moment it arrives (before pi has it). */
  add(item: QueuedPromptItem, payload: P): void {
    this.ledger.add(item, payload);
  }

  /**
   * Hand prompt `id` to pi, one prompt at a time in arrival order.
   *
   * `prepare` builds the turn message and returns the call that enqueues it
   * (pi's prompt with a streamingBehavior). The message object pi enqueues is
   * recorded for `id`. The next prompt starts as soon as this one is in pi's
   * hands, even if pi decided to run it as a fresh turn.
   *
   * Returns the payload when the prompt never waited in pi's queue (pi sent it
   * straight away and no `message_start` was seen yet, or an extension handled
   * it) so the caller can show it in chat; undefined when it is queued,
   * removed, or already consumed.
   */
  async deliver(id: string, prepare: () => Promise<() => Promise<void>>): Promise<P | undefined> {
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.chain;
    this.chain = previous.then(() => turn);
    await previous;
    const entry = this.ledger.find(id);
    try {
      if (entry?.state !== "pending") return undefined;
      let enqueue: () => Promise<void>;
      try {
        enqueue = await prepare();
      } catch (error) {
        this.ledger.drop(entry);
        throw error;
      }
      // Removed while its message was being prepared: never reaches pi.
      if (!this.ledger.includes(entry)) return undefined;
      this.ledger.beginCapture(entry, release);
      try {
        await enqueue();
      } catch (error) {
        this.ledger.drop(entry);
        throw error;
      } finally {
        this.ledger.endCapture(entry);
      }
      if (this.ledger.isCapturing(entry) && this.ledger.includes(entry)) {
        this.ledger.drop(entry);
        return entry.payload;
      }
      return undefined;
    } finally {
      release();
    }
  }

  /**
   * Remove one queued prompt by id. Refused (removed: false) when pi already
   * took it off the queue to send it, or while it is being handed to pi.
   */
  remove(id: string): PromptQueueRemoveResult {
    const removed = this.ledger.removeWith(id, (entry) => {
      const queue =
        entry.item.delivery === "steer" ? this.agent.steeringQueue : this.agent.followUpQueue;
      const index = entry.message ? queue.messages.indexOf(entry.message) : -1;
      if (index === -1) return false;
      queue.messages.splice(index, 1);
      this.forgetDisplayText(entry);
      return true;
    });
    return { removed };
  }

  /**
   * pi is about to show a user message (its `message_start`). Returns the
   * payload of the queued prompt that message delivers, if any.
   */
  consume(message: unknown): P | undefined {
    return this.ledger.consume(message);
  }

  /** After pi's turn ends: forget entries pi no longer holds (nothing to send). */
  reconcile(): void {
    const held = new Set<unknown>([
      ...this.agent.steeringQueue.messages,
      ...this.agent.followUpQueue.messages,
    ]);
    this.ledger.reconcile((message) => held.has(message));
  }

  /**
   * Stop: hand back every prompt still waiting, in arrival order, and forget
   * them. The caller clears pi's own queues; entries not yet handed to pi
   * never reach it (deliver() sees them gone).
   */
  drain(): P[] {
    return this.ledger.drain();
  }

  /** Forget everything (session disposed); returns whether anything was shown. */
  clear(): boolean {
    return this.ledger.clear();
  }

  /** Keep pi's own string mirror of the queue in step (it matches by text). */
  private forgetDisplayText(entry: PromptQueueLedgerEntry<P, object>): void {
    const list =
      entry.item.delivery === "steer"
        ? this.session.getSteeringMessages?.()
        : this.session.getFollowUpMessages?.();
    if (!Array.isArray(list) || !entry.message) return;
    const index = (list as string[]).lastIndexOf(userMessageText(entry.message));
    if (index !== -1) (list as string[]).splice(index, 1);
  }
}
