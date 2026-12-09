import type { DatabaseSync } from "node:sqlite";
import {
  MAX_AGENT_EVENT_PAGE_SIZE,
  MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES,
} from "../../shared/agent-events";
import type { PromptImageAttachment } from "../../shared/contracts";
import type { ReviewLedgerScope, ReviewOriginKind } from "./review-ledger-store";

export type ReviewHistorySnapshot = ReviewLedgerScope & {
  originKind: ReviewOriginKind;
  originMessageId: string | null;
  originRequestEventCursor: number | null;
  eventCursor: number;
  entryCount: number;
};

type ReviewHistoryEntry = {
  sequence: number;
  kind: "event" | "legacy_prompt";
  recordId: string;
  originEventCursor: number | null;
  payloadJson: string;
  createdAt: string;
};

type HistoryCursor = ReviewLedgerScope & { eventCursor: number; afterSequence: number };

function isPromptImageAttachment(value: unknown): value is PromptImageAttachment {
  if (!value || typeof value !== "object") return false;
  const { type, data, mimeType, name } = value as Partial<PromptImageAttachment>;
  return (
    type === "image" &&
    typeof data === "string" &&
    data.length > 0 &&
    typeof mimeType === "string" &&
    mimeType.startsWith("image/") &&
    (name === undefined || typeof name === "string")
  );
}

/** Called inside the same write transaction as the review's initial queued event. */
export function captureReviewHistory(db: DatabaseSync, scope: ReviewLedgerScope): void {
  if (!db.isTransaction)
    throw new Error("Review history capture requires the admission transaction");
  const snapshot = db
    .prepare(`
    insert into review_history_snapshots (review_id, event_cursor)
    select r.id, (select coalesce(max(rowid), 0) from agent_events where session_id = r.origin_session_id)
    from review_runs r where r.id = ? and r.origin_session_id = ? and r.origin_agent_run_id is ?
      and not exists (select 1 from review_lifecycle_events where review_id = r.id)
  `)
    .run(scope.runId, scope.originSessionId, scope.originAgentRunId);
  if (snapshot.changes !== 1)
    throw new Error("Review admission history is unavailable in the requested scope");

  const entries = db
    .prepare(`
    with frozen_events as (
      select e.rowid as origin_cursor, e.rowid as source_order, 'event' as kind,
        e.id as record_id, e.payload_json, e.created_at
      from agent_events e
      where e.session_id = ?
        and e.rowid <= (select event_cursor from review_history_snapshots where review_id = ?)
    ), legacy_prompts as (
      select (
        select min(e.rowid) from agent_events e
        where e.session_id = r.session_id and e.type = 'run.started' and e.run_id = r.id
      ) as origin_cursor, r.rowid as source_order, 'legacy_prompt' as kind, r.id as record_id,
        json_object('runId', r.id, 'messageId', coalesce(r.user_message_id, 'user:' || r.id),
          'prompt', r.prompt) as payload_json, r.started_at as created_at
      from agent_runs r where r.session_id = ? and not exists (
        select 1 from agent_events e where e.session_id = r.session_id and e.type = 'message.delta'
          and e.message_id = coalesce(r.user_message_id, 'user:' || r.id)
          and trim(case when json_valid(e.payload_json) then json_extract(e.payload_json, '$.delta') end) <> ''
          and exists (
            select 1 from agent_events heading
            where heading.session_id = e.session_id and heading.type = 'message.started'
              and heading.message_id = e.message_id
              and case when json_valid(heading.payload_json) then json_extract(heading.payload_json, '$.role') end = 'user'
          )
      )
    ), entries as (select * from frozen_events union all select * from legacy_prompts)
    insert into review_history_entries
      (review_id, sequence, kind, record_id, origin_event_cursor, payload_json, created_at)
    select ?, row_number() over (order by coalesce(origin_cursor, 0), kind = 'event', source_order),
      kind, record_id, origin_cursor, payload_json, created_at from entries
  `)
    .run(scope.originSessionId, scope.runId, scope.originSessionId, scope.runId);

  db.prepare("update review_history_snapshots set entry_count = ? where review_id = ?").run(
    entries.changes,
    scope.runId,
  );
}

/** Local history archive. Dispatch must select which archived content to send to a model. */
export class ReviewHistoryStore {
  constructor(private readonly db: DatabaseSync) {}

  getSnapshot(scope: ReviewLedgerScope): ReviewHistorySnapshot {
    const snapshot = this.db
      .prepare(`
      select r.id as runId, r.origin_kind as originKind, r.origin_session_id as originSessionId,
        r.origin_agent_run_id as originAgentRunId, r.origin_message_id as originMessageId,
        r.origin_request_event_cursor as originRequestEventCursor,
        s.event_cursor as eventCursor, s.entry_count as entryCount
      from review_history_snapshots s join review_runs r on r.id = s.review_id
      where r.id = ? and r.origin_session_id = ? and r.origin_agent_run_id is ?
    `)
      .get(scope.runId, scope.originSessionId, scope.originAgentRunId) as
      | ReviewHistorySnapshot
      | undefined;
    if (!snapshot) throw new Error("Frozen review history is unavailable in the requested scope");
    return snapshot;
  }

  getEntry(
    scope: ReviewLedgerScope,
    kind: ReviewHistoryEntry["kind"],
    recordId: string,
  ): ReviewHistoryEntry {
    const snapshot = this.getSnapshot(scope);
    const entry = this.db
      .prepare(`
      select sequence, kind, record_id as recordId, origin_event_cursor as originEventCursor,
        payload_json as payloadJson, created_at as createdAt from review_history_entries
      where review_id = ? and kind = ? and record_id = ?
    `)
      .get(snapshot.runId, kind, recordId) as ReviewHistoryEntry | undefined;
    if (!entry)
      throw new Error("Frozen review history entry is unavailable in the requested scope");
    return entry;
  }

  listOriginAttachmentRefs(scope: ReviewLedgerScope): string[] {
    return this.originAttachments(scope).map(({ reference }) => reference);
  }

  getOriginAttachment(scope: ReviewLedgerScope, reference: string): PromptImageAttachment {
    const entry = this.originAttachments(scope).find((item) => item.reference === reference);
    if (!entry) throw new Error("Review attachment is unavailable in the requested origin scope");
    return entry.attachment;
  }

  private originAttachments(scope: ReviewLedgerScope): Array<{
    reference: string;
    attachment: PromptImageAttachment;
  }> {
    const snapshot = this.getSnapshot(scope);
    const entry = this.db
      .prepare(`select record_id as recordId, payload_json as payloadJson
      from review_history_entries where review_id = ? and kind = 'event'
        and case when json_valid(payload_json) then
          json_extract(payload_json, '$.type') = 'message.started'
          and json_extract(payload_json, '$.role') = 'user'
          and json_extract(payload_json, '$.sessionId') = ?
          and json_extract(payload_json, '$.messageId') = ?
        end
      order by sequence desc limit 1`)
      .get(snapshot.runId, snapshot.originSessionId, snapshot.originMessageId) as
      | { recordId: string; payloadJson: string }
      | undefined;
    if (!entry) return [];
    const { attachments } = JSON.parse(entry.payloadJson) as { attachments?: unknown };
    if (attachments === undefined || attachments === null) return [];
    if (!Array.isArray(attachments) || !attachments.every(isPromptImageAttachment)) {
      throw new Error("Frozen review origin has invalid prompt attachments");
    }
    return attachments.map((attachment, index) => ({
      reference: `${entry.recordId}:attachment:${index}`,
      attachment,
    }));
  }

  readPage(scope: ReviewLedgerScope, options: { limit?: number; cursor?: HistoryCursor } = {}) {
    const snapshot = this.getSnapshot(scope);
    const { limit = 128, cursor } = options;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_AGENT_EVENT_PAGE_SIZE) {
      throw new Error("Invalid review history page size");
    }
    if (
      cursor &&
      (cursor.runId !== snapshot.runId ||
        cursor.originSessionId !== snapshot.originSessionId ||
        cursor.originAgentRunId !== snapshot.originAgentRunId ||
        cursor.eventCursor !== snapshot.eventCursor ||
        !Number.isSafeInteger(cursor.afterSequence) ||
        cursor.afterSequence < 1 ||
        cursor.afterSequence >= snapshot.entryCount)
    ) {
      throw new Error("Invalid review history cursor");
    }

    const entries = this.db
      .prepare(`
      with candidates as (
        select sequence, length(cast(payload_json as blob)) as payload_bytes
        from review_history_entries where review_id = ? and sequence > ? order by sequence limit ?
      ), budget as (
        select sequence, row_number() over (order by sequence) as ordinal,
          sum(payload_bytes) over (order by sequence) as bytes from candidates
      )
      select e.sequence, e.kind, e.record_id as recordId, e.origin_event_cursor as originEventCursor,
        e.payload_json as payloadJson, e.created_at as createdAt
      from review_history_entries e join budget b using (sequence)
      where e.review_id = ? and (b.ordinal = 1 or b.bytes <= ?) order by e.sequence
    `)
      .all(
        snapshot.runId,
        cursor?.afterSequence ?? 0,
        limit,
        snapshot.runId,
        MAX_RUN_EVENT_PAYLOAD_PAGE_BYTES,
      ) as ReviewHistoryEntry[];
    const last = entries.at(-1);
    const nextCursor =
      last && last.sequence < snapshot.entryCount
        ? {
            runId: snapshot.runId,
            originSessionId: snapshot.originSessionId,
            originAgentRunId: snapshot.originAgentRunId,
            eventCursor: snapshot.eventCursor,
            afterSequence: last.sequence,
          }
        : null;
    return { snapshot, entries, nextCursor };
  }
}
