import type { DatabaseSync } from "node:sqlite";

/**
 * Rebuilds `agent_review_runtime_provenance` so `review_id` references
 * `review_runs(id)` instead of the retired `agent_reviews(id)`.
 *
 * Migration safety, per the coordination decision: productive writes to this
 * table were removed in cf5ff261 before the v0.1.41 release (3d35d1b0), so no
 * published version ever wrote a row. The table is schema-only in every
 * released build; discarding legacy/dev rows is safe and no artificial legacy
 * row is migrated.
 */
export function migrateReviewRuntimeProvenance(db: DatabaseSync): void {
  const table = db
    .prepare("select 1 as present from sqlite_master where type = 'table' and name = ?")
    .get("agent_review_runtime_provenance");
  if (!table) return;
  const fk = db.prepare("PRAGMA foreign_key_list(agent_review_runtime_provenance)").all() as Array<{
    table: string;
    from: string;
  }>;
  const referencesReviewRuns = fk.some(
    (entry) => entry.table === "review_runs" && entry.from === "review_id",
  );
  if (referencesReviewRuns) return;

  if (db.isTransaction) {
    throw new Error("Review runtime provenance migration cannot run inside a transaction");
  }
  db.exec("pragma foreign_keys = off");
  db.exec("begin immediate");
  try {
    // Rows are discarded deliberately: no published build ever wrote one, and
    // any dev-era row references a foreign key the schema no longer honors.
    db.exec("drop table agent_review_runtime_provenance");
    db.exec(reviewRuntimeProvenanceTableSql);
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  } finally {
    db.exec("pragma foreign_keys = on");
  }
  const violations = db.prepare("pragma foreign_key_check").all() as unknown[];
  if (violations.length > 0) {
    throw new Error("Review runtime provenance migration left SQLite foreign key violations");
  }
}

export const reviewRuntimeProvenanceTableSql = `
    create table if not exists agent_review_runtime_provenance (
      review_id text primary key references review_runs(id) on delete cascade,
      consumer_id text not null,
      operation_id text,
      artifact_version text,
      artifact_digest text,
      manifest_selected text,
      runtime_event_refs_json text not null,
      diagnostic_refs_json text not null,
      lease_cancel_outcome_json text not null,
      runtime_ready_observed_before_review_start integer not null,
      local_execution_fallback_observed integer not null,
      local_analysis_label text,
      preparation_failure_kind text,
      created_at text not null,
      updated_at text not null
    );`;

// NULL, malformed or future outcome shapes still need inspection. CASE keeps
// invalid JSON away from json_extract on both index updates and reads.
export const pendingRuntimeLeaseSql = `(case when json_valid(lease_cancel_outcome_json)
  then coalesce(json_extract(lease_cancel_outcome_json, '$.outcome'), '')
  else '' end) not in ('confirmed_cancelled', 'outcome_unknown')`;
