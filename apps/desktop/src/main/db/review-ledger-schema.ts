import type { DatabaseSync } from "node:sqlite";

export function migrateReviewLedger(db: DatabaseSync): void {
  db.exec(`
    create table if not exists review_runs (
      id text primary key not null,
      schema_version integer not null default 1 check (schema_version = 1),
      origin_session_id text not null references agent_sessions(id) on delete cascade,
      origin_agent_run_id text not null,
      origin_message_id text not null,
      workspace_id text not null,
      mode text not null,
      provider_id text not null,
      model_id text not null,
      effort_id text not null,
      context_snapshot_id text,
      source_snapshot_id text,
      child_session_id text unique,
      environment_profile_id text not null,
      policy_snapshot_id text not null,
      review_verdict text not null default 'pending',
      coverage_status text not null default 'planned',
      test_verdict text not null default 'not_run',
      evidence_status text not null default 'pending',
      patch_status text not null default 'not_requested',
      created_at text not null,
      check ((context_snapshot_id is null) = (source_snapshot_id is null))
    );

    create index if not exists idx_review_runs_origin
      on review_runs(origin_session_id, origin_agent_run_id);

    create table if not exists review_lifecycle_events (
      review_id text not null references review_runs(id) on delete cascade,
      sequence integer not null check (sequence >= 1),
      id text not null,
      from_status text,
      to_status text not null,
      event_json text not null,
      created_at text not null,
      primary key (review_id, sequence),
      unique (review_id, id)
    );
  `);
}
