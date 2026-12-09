import type { DatabaseSync } from "node:sqlite";

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_xinfo(${table})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

function tableExists(db: DatabaseSync, table: string): boolean {
  const row = db
    .prepare("select 1 as present from sqlite_master where type = 'table' and name = ?")
    .get(table);
  return row !== undefined;
}

function rebuildReviewRunsForOriginKinds(db: DatabaseSync): void {
  if (!tableExists(db, "review_runs") || hasColumn(db, "review_runs", "origin_kind")) return;

  if (db.isTransaction) {
    throw new Error("Review ledger origin migration cannot run inside a transaction");
  }
  const foreignKeysInitially =
    (db.prepare("pragma foreign_keys").get() as { foreign_keys: number }).foreign_keys === 1;
  const legacyModelSelectionSource = hasColumn(db, "review_runs", "model_selection_source")
    ? "model_selection_source"
    : "'origin-session-legacy-unclassified'";
  db.exec("pragma foreign_keys = off");
  db.exec("begin immediate");
  try {
    db.exec(`
      create table review_runs__origin_migration (
        id text primary key not null,
        schema_version integer not null default 1 check (schema_version = 1),
        origin_kind text not null default 'agent_tool_invocation'
          check (origin_kind in ('agent_tool_invocation', 'workspace_review_action')),
        origin_session_id text not null references agent_sessions(id) on delete cascade,
        origin_agent_run_id text,
        origin_message_id text,
        origin_request_event_cursor integer,
        workspace_id text not null,
        mode text not null,
        provider_id text not null,
        model_id text not null,
        effort_id text not null,
        model_selection_source text not null check (model_selection_source in ('origin-session-user-selection', 'origin-session-probe-controlled', 'origin-session-legacy-unclassified')),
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
        check ((context_snapshot_id is null) = (source_snapshot_id is null)),
        check (
          (origin_kind = 'agent_tool_invocation'
            and origin_agent_run_id is not null
            and origin_message_id is not null
            and origin_request_event_cursor is null)
          or
          (origin_kind = 'workspace_review_action'
            and origin_agent_run_id is null
            and origin_message_id is null
            and origin_request_event_cursor is not null)
        )
      );

      insert into review_runs__origin_migration (
        id, schema_version, origin_kind, origin_session_id, origin_agent_run_id,
        origin_message_id, origin_request_event_cursor, workspace_id, mode,
        provider_id, model_id, effort_id, model_selection_source,
        context_snapshot_id, source_snapshot_id, child_session_id,
        environment_profile_id, policy_snapshot_id, review_verdict,
        coverage_status, test_verdict, evidence_status, patch_status, created_at
      )
      select
        id, schema_version, 'agent_tool_invocation', origin_session_id, origin_agent_run_id,
        origin_message_id, null, workspace_id, mode,
        provider_id, model_id, effort_id, ${legacyModelSelectionSource},
        context_snapshot_id, source_snapshot_id, child_session_id,
        environment_profile_id, policy_snapshot_id, review_verdict,
        coverage_status, test_verdict, evidence_status, patch_status, created_at
      from review_runs;

      drop table review_runs;
      alter table review_runs__origin_migration rename to review_runs;
    `);
    db.exec("commit");
  } catch (error) {
    if (db.isTransaction) {
      db.exec("rollback");
    }
    throw error;
  } finally {
    db.exec(`pragma foreign_keys = ${foreignKeysInitially ? "on" : "off"}`);
  }
  const violations = db.prepare("pragma foreign_key_check").all() as unknown[];
  if (violations.length > 0) {
    throw new Error("Review ledger origin migration left SQLite foreign key violations");
  }
}

export function migrateReviewLedger(db: DatabaseSync): void {
  rebuildReviewRunsForOriginKinds(db);
  db.exec(`
    create table if not exists review_runs (
      id text primary key not null,
      schema_version integer not null default 1 check (schema_version = 1),
      origin_kind text not null default 'agent_tool_invocation'
        check (origin_kind in ('agent_tool_invocation', 'workspace_review_action')),
      origin_session_id text not null references agent_sessions(id) on delete cascade,
      origin_agent_run_id text,
      origin_message_id text,
      origin_request_event_cursor integer,
      workspace_id text not null,
      mode text not null,
      provider_id text not null,
      model_id text not null,
      effort_id text not null,
      model_selection_source text not null check (model_selection_source in ('origin-session-user-selection', 'origin-session-probe-controlled', 'origin-session-legacy-unclassified')),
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
      check ((context_snapshot_id is null) = (source_snapshot_id is null)),
      check (
        (origin_kind = 'agent_tool_invocation'
          and origin_agent_run_id is not null
          and origin_message_id is not null
          and origin_request_event_cursor is null)
        or
        (origin_kind = 'workspace_review_action'
          and origin_agent_run_id is null
          and origin_message_id is null
          and origin_request_event_cursor is not null)
      )
    );

    create index if not exists idx_review_runs_origin
      on review_runs(origin_session_id, origin_agent_run_id);

    create table if not exists review_history_snapshots (
      review_id text primary key not null references review_runs(id) on delete cascade,
      event_cursor integer not null check (event_cursor >= 0),
      entry_count integer not null default 0 check (entry_count >= 0)
    );

    create table if not exists review_history_entries (
      review_id text not null references review_history_snapshots(review_id) on delete cascade,
      sequence integer not null check (sequence > 0),
      kind text not null check (kind in ('event', 'legacy_prompt')),
      record_id text not null,
      origin_event_cursor integer,
      payload_json text not null,
      created_at text not null,
      primary key (review_id, sequence),
      unique (review_id, kind, record_id)
    );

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

    create table if not exists review_attempts (
      id text primary key not null,
      review_id text not null references review_runs(id) on delete cascade,
      sequence integer not null check (sequence >= 1),
      retry_of_attempt_id text,
      started_at text not null,
      unique (review_id, id),
      unique (review_id, sequence),
      foreign key (review_id, retry_of_attempt_id) references review_attempts(review_id, id)
    );

    create table if not exists review_attempt_settlements (
      attempt_id text primary key not null references review_attempts(id) on delete cascade,
      state text not null check (state in ('completed', 'failed', 'interrupted', 'cancelled')),
      ended_at text not null
    );

    create table if not exists review_context_attempt_owners (
      attempt_id text primary key not null references review_attempts(id) on delete cascade,
      pid integer not null check (pid between 1 and 2147483647)
    );

    create table if not exists review_commands (
      id text primary key not null,
      review_id text not null,
      attempt_id text not null,
      sequence integer not null check (sequence >= 1),
      tool text not null,
      cwd text not null,
      arguments_hash text not null check (length(arguments_hash) = 64 and arguments_hash not glob '*[^0-9a-f]*'),
      intent_hash text not null check (length(intent_hash) = 64 and intent_hash not glob '*[^0-9a-f]*'),
      intended_at text not null,
      unique (review_id, sequence),
      foreign key (review_id, attempt_id) references review_attempts(review_id, id) on delete cascade
    );

    create index if not exists idx_review_commands_attempt on review_commands(review_id, attempt_id);

    create table if not exists review_command_events (
      command_id text not null references review_commands(id) on delete cascade,
      phase text not null check (phase in ('dispatch_claimed', 'dispatched', 'settled')),
      created_at text not null,
      result_state text check (result_state in ('observed_success', 'observed_failed', 'blocked', 'cancelled')),
      exit_code integer,
      reason_code text,
      primary key (command_id, phase),
      check ((phase = 'settled') = (result_state is not null))
    );

    create unique index if not exists idx_review_commands_scope_id
      on review_commands(review_id, attempt_id, id);

    create table if not exists review_artifacts (
      id text primary key not null,
      review_id text not null,
      attempt_id text not null,
      sequence integer not null check (sequence >= 1),
      kind text not null,
      media_type text not null,
      size_bytes integer not null check (size_bytes >= 0),
      sha256 text not null check (length(sha256) = 64 and sha256 not glob '*[^0-9a-f]*'),
      completeness text not null check (completeness in ('complete', 'partial')),
      scenario_id text,
      capture_policy_id text,
      storage_key text not null,
      imported_at text not null,
      unique (review_id, sequence),
      foreign key (review_id, attempt_id) references review_attempts(review_id, id) on delete cascade
    );

    create table if not exists review_artifact_import_failures (
      review_id text not null,
      attempt_id text not null,
      artifact_id text not null,
      reason_code text not null check (reason_code in ('quota_exceeded', 'transfer_interrupted', 'integrity_mismatch')),
      recorded_at text not null,
      primary key (review_id, attempt_id, artifact_id),
      foreign key (review_id, attempt_id) references review_attempts(review_id, id) on delete cascade
    );

    create table if not exists review_tests (
      id text primary key not null,
      review_id text not null,
      attempt_id text not null,
      command_id text not null,
      sequence integer not null check (sequence >= 1),
      observation_json text not null check (json_valid(observation_json)),
      recorded_at text not null,
      unique (review_id, sequence),
      foreign key (review_id, attempt_id, command_id)
        references review_commands(review_id, attempt_id, id) on delete cascade
    );

    create table if not exists review_findings (
      id text primary key not null,
      review_id text not null references review_runs(id) on delete cascade,
      sequence integer not null check (sequence >= 1),
      finding_json text not null check (json_valid(finding_json)),
      created_at text not null,
      unique (review_id, sequence)
    );

    create table if not exists reviewer_child_outputs (
      review_id text primary key not null references review_runs(id) on delete cascade,
      output_json text not null check (json_valid(output_json)),
      unsupported_hypothesis_count integer not null check (unsupported_hypothesis_count >= 0),
      contract_retry_count integer not null default 0 check (contract_retry_count in (0, 1)),
      created_at text not null
    );

    create table if not exists review_assessments (
      review_id text not null references review_runs(id) on delete cascade,
      sequence integer not null check (sequence >= 1),
      id text not null,
      assessment_json text not null check (json_valid(assessment_json)),
      created_at text not null,
      primary key (review_id, sequence),
      unique (review_id, id)
    );

    create unique index if not exists idx_review_findings_scope_id on review_findings(review_id, id);

    create table if not exists review_patches (
      id text primary key not null,
      review_id text not null,
      finding_id text not null,
      sequence integer not null check (sequence >= 1),
      base_snapshot_id text not null,
      result_snapshot_id text not null,
      precondition_hash text not null check (length(precondition_hash) = 64 and precondition_hash not glob '*[^0-9a-f]*'),
      created_at text not null,
      unique (review_id, sequence),
      foreign key (review_id, finding_id) references review_findings(review_id, id) on delete cascade
    );

    create table if not exists review_patch_outcomes (
      patch_id text primary key not null references review_patches(id) on delete cascade,
      status text not null check (status in ('applied', 'rejected', 'failed')),
      observed_snapshot_id text,
      settled_at text not null,
      check ((status = 'applied') = (observed_snapshot_id is not null))
    );

    create table if not exists review_result_outbox (
      review_id text primary key not null references review_runs(id) on delete cascade,
      result_id text not null unique,
      request_hash text not null check (length(request_hash) = 64),
      result_json text not null check (json_valid(result_json)),
      event_cursor integer unique check (event_cursor > 0)
    );

    create table if not exists review_delivery_tombstones (
      review_id text primary key not null,
      removed_at text not null
    );

    create trigger if not exists review_delivery_remember_removal after delete on review_runs
    begin
      insert into review_delivery_tombstones (review_id, removed_at)
      values (old.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      on conflict(review_id) do nothing;
    end;

    create trigger if not exists review_delivery_preserve_removed_identity before insert on review_runs
    when exists (select 1 from review_delivery_tombstones where review_id = new.id)
    begin
      select raise(abort, 'Removed review identity cannot be reused');
    end;
  `);

  if (!hasColumn(db, "review_runs", "model_selection_source")) {
    db.exec(`
      alter table review_runs
      add column model_selection_source text not null
        default 'origin-session-legacy-unclassified'
        check (model_selection_source in ('origin-session-user-selection', 'origin-session-probe-controlled', 'origin-session-legacy-unclassified'))
    `);
  }
  if (!hasColumn(db, "review_artifacts", "scenario_id")) {
    db.exec("alter table review_artifacts add column scenario_id text");
  }
  if (!hasColumn(db, "review_artifacts", "capture_policy_id")) {
    db.exec("alter table review_artifacts add column capture_policy_id text");
  }
  if (!hasColumn(db, "reviewer_child_outputs", "contract_retry_count")) {
    db.exec(`
      alter table reviewer_child_outputs
      add column contract_retry_count integer not null default 0
        check (contract_retry_count in (0, 1))
    `);
  }
}
