pub mod adapters;
pub mod evidence;
pub mod orchestrator;
pub mod preparation;
pub mod readiness;
pub mod recovery;

use chrono::Utc;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

pub const CONTRACT_REVISION: &str = "2026-12-05-rev004-runtime-manager-contract";
pub const SCHEMA_VERSION: u32 = 1;

pub type Result<T> = std::result::Result<T, RuntimeManagerError>;

#[derive(Debug)]
pub struct RuntimeManagerError {
    pub code: &'static str,
    pub message: String,
}

impl RuntimeManagerError {
    fn store(error: impl std::fmt::Display) -> Self {
        Self {
            code: "PRX_ENV_STORE",
            message: error.to_string(),
        }
    }
    fn conflict(message: impl Into<String>) -> Self {
        Self {
            code: "PRX_ENV_CONFLICT",
            message: message.into(),
        }
    }
}

impl std::fmt::Display for RuntimeManagerError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for RuntimeManagerError {}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeOperation {
    pub schema_version: u32,
    pub request_id: String,
    pub operation_id: String,
    pub installation_id: String,
    pub consumer_id: String,
    pub contract_revision: String,
    pub state: String,
    pub stage: String,
    pub platform: String,
    #[serde(default)]
    pub artifact_version: String,
    #[serde(default)]
    pub artifact_digest: String,
    #[serde(default)]
    pub manifest_selected: String,
    pub ownership: String,
    pub checkpoint_id: String,
    pub event_sequence: i64,
    pub diagnostic_refs: Vec<String>,
    pub compatible_profile_key: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConsumerLease {
    pub schema_version: u32,
    pub lease_id: String,
    pub consumer_id: String,
    pub installation_id: String,
    pub operation_id: String,
    pub compatible_profile_key: String,
    pub state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MutationIntent {
    pub schema_version: u32,
    pub intent_id: String,
    pub operation_id: String,
    pub stage: String,
    pub mutation_kind: String,
    pub persisted_before_dispatch: bool,
    pub outcome_observed: bool,
    pub uncertain: bool,
    pub automatic_replay_allowed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnsureReadyRequest {
    pub request_id: String,
    pub consumer_id: String,
    pub installation_id: String,
    pub compatible_profile_key: String,
    pub platform: String,
    #[serde(default)]
    pub artifact_version: String,
    #[serde(default)]
    pub artifact_digest: String,
    #[serde(default)]
    pub manifest_selected: String,
    pub ownership: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadinessVerification {
    pub schema_version: u32,
    pub binary_present: bool,
    pub endpoint_responding: bool,
    pub capabilities: Map<String, Value>,
    pub artifact_digest: String,
    pub image_digest: String,
    pub capability_probes_observed: bool,
    #[serde(default)]
    pub evidence_refs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeErrorReport {
    pub schema_version: u32,
    pub code: String,
    pub operation_id: String,
    pub stage: String,
    pub summary: String,
    pub observed_cause: String,
    pub impact: String,
    pub retryable: bool,
    pub user_action: String,
    pub diagnostic_id: String,
    pub sanitized: bool,
}

pub struct KiriRuntimeStore {
    connection: Mutex<Connection>,
}

impl KiriRuntimeStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        if let Some(parent) = path.as_ref().parent() {
            std::fs::create_dir_all(parent).map_err(RuntimeManagerError::store)?;
        }
        Self::initialize(Connection::open(path).map_err(RuntimeManagerError::store)?)
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::initialize(Connection::open_in_memory().map_err(RuntimeManagerError::store)?)
    }

    fn initialize(mut connection: Connection) -> Result<Self> {
        connection
            .busy_timeout(std::time::Duration::from_secs(2))
            .map_err(RuntimeManagerError::store)?;
        connection
            .pragma_update(None, "foreign_keys", true)
            .map_err(RuntimeManagerError::store)?;
        let transaction = transaction(&mut connection)?;
        let bindings_exist: bool = transaction
            .query_row(
                "select exists(select 1 from sqlite_schema where type = 'table' and name = 'kiri_runtime_requests')",
                [],
                |row| row.get(0),
            )
            .map_err(RuntimeManagerError::store)?;
        transaction
            .execute_batch(SCHEMA)
            .map_err(RuntimeManagerError::store)?;
        if !bindings_exist {
            transaction
                .execute_batch(BACKFILL_REQUEST_BINDINGS)
                .map_err(RuntimeManagerError::store)?;
        }
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    /// Idempotently admits a consumer. Compatible concurrent consumers join the
    /// same installation operation; a repeated request returns its original op.
    pub fn ensure_ready(&self, request: &EnsureReadyRequest) -> Result<RuntimeOperation> {
        validate_request(request)?;
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        if let Some(operation) = operation_for_request(&transaction, request)? {
            transaction.commit().map_err(RuntimeManagerError::store)?;
            return Ok(operation);
        }

        let joinable = select_joinable_operation(
            &transaction,
            &request.installation_id,
            &request.compatible_profile_key,
        )?;
        let operation = if let Some(mut existing) = joinable {
            if !operation_matches_scope(&existing, request) {
                return Err(RuntimeManagerError::conflict(
                    "shared preparation has a different platform or installation ownership",
                ));
            }
            append_event_locked(
                &transaction,
                &mut existing,
                "ensure_ready.joined",
                json!({
                  "consumerId": request.consumer_id,
                  "requestId": request.request_id,
                }),
            )?;
            existing
        } else {
            let now = timestamp();
            let operation = RuntimeOperation {
                schema_version: SCHEMA_VERSION,
                request_id: request.request_id.clone(),
                operation_id: operation_id(),
                installation_id: request.installation_id.clone(),
                consumer_id: request.consumer_id.clone(),
                contract_revision: CONTRACT_REVISION.to_string(),
                state: "preparing".to_string(),
                stage: "detect".to_string(),
                platform: request.platform.clone(),
                artifact_version: request.artifact_version.clone(),
                artifact_digest: request.artifact_digest.clone(),
                manifest_selected: request.manifest_selected.clone(),
                ownership: validate_ownership(&request.ownership)?,
                checkpoint_id: format!("checkpoint-{}", Uuid::new_v4()),
                event_sequence: 0,
                diagnostic_refs: Vec::new(),
                compatible_profile_key: request.compatible_profile_key.clone(),
                created_at: now.clone(),
                updated_at: now,
            };
            insert_operation(&transaction, &operation)?;
            let mut operation = operation;
            append_event_locked(
                &transaction,
                &mut operation,
                "ensure_ready.started",
                json!({
                  "consumerId": request.consumer_id,
                  "requestId": request.request_id,
                }),
            )?;
            operation
        };
        transaction
            .execute(
                "insert into kiri_runtime_requests (request_id, operation_id, consumer_id) values (?1, ?2, ?3)",
                params![request.request_id, operation.operation_id, request.consumer_id],
            )
            .map_err(RuntimeManagerError::store)?;
        upsert_lease(
            &transaction,
            &operation,
            &request.consumer_id,
            &request.compatible_profile_key,
        )?;
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(operation)
    }

    pub fn get_operation(&self, operation_id: &str) -> Result<Option<RuntimeOperation>> {
        let connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        operation_by_id(&connection, operation_id)
    }

    pub fn read_events(&self, operation_id: &str, after_sequence: i64) -> Result<Vec<Value>> {
        let connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let mut statement = connection
            .prepare(
                "select sequence, event_type, payload_json, created_at from kiri_runtime_events
       where operation_id = ?1 and sequence > ?2 order by sequence",
            )
            .map_err(RuntimeManagerError::store)?;
        let rows = statement
            .query_map(params![operation_id, after_sequence], |row| {
                let payload: String = row.get(2)?;
                Ok(json!({
                  "sequence": row.get::<_, i64>(0)?,
                  "type": row.get::<_, String>(1)?,
                  "payload": serde_json::from_str::<Value>(&payload).unwrap_or(Value::Null),
                  "createdAt": row.get::<_, String>(3)?,
                }))
            })
            .map_err(RuntimeManagerError::store)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(RuntimeManagerError::store)
    }

    /// Cancels one consumer lease. Shared preparation continues while another
    /// active lease needs it; cancellation never uses cleanup replay.
    pub fn cancel_consumer(&self, consumer_id: &str) -> Result<Value> {
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        let lease: Option<(String, String)> = transaction.query_row(
      "select lease_id, operation_id from kiri_runtime_leases where consumer_id = ?1 and state = 'active' order by rowid desc limit 1",
      [consumer_id], |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(RuntimeManagerError::store)?;
        let Some((lease_id, operation_id)) = lease else {
            transaction.commit().map_err(RuntimeManagerError::store)?;
            return Ok(
                json!({"outcome":"confirmed_cancelled","consumerId":consumer_id,"cancelIntentPersisted":false,"stopSharedInstallation":false,"observedCancellation":true,"automaticCleanupReplayAllowed":false}),
            );
        };
        transaction
            .execute(
                "update kiri_runtime_leases set state = 'cancelled' where lease_id = ?1",
                [&lease_id],
            )
            .map_err(RuntimeManagerError::store)?;
        let active: i64 = transaction.query_row(
      "select count(*) from kiri_runtime_leases where operation_id = ?1 and state = 'active'",
      [&operation_id], |row| row.get(0),
    ).map_err(RuntimeManagerError::store)?;
        let mut operation = require_operation(&transaction, &operation_id)?;
        let stop_shared = active == 0 && operation.state == "preparing";
        if stop_shared {
            let intent = self.begin_mutation_in(
                &transaction,
                &operation_id,
                "cancel",
                "cancel_shared_preparation",
            )?;
            debug_assert!(intent.persisted_before_dispatch);
            operation.state = "cancelling".to_string();
        }
        append_event_locked(
            &transaction,
            &mut operation,
            "consumer.cancelled",
            json!({
              "consumerId": consumer_id,
              "stopSharedInstallation": stop_shared,
            }),
        )?;
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(json!({
          "outcome": if stop_shared { "outcome_unknown" } else { "confirmed_cancelled" },
          "consumerId":consumer_id,
          "operationId":operation_id,
          "cancelIntentPersisted":true,
          "stopSharedInstallation":stop_shared,
          "observedCancellation":!stop_shared,
          "automaticCleanupReplayAllowed":false,
        }))
    }

    /// Marks mutations left unobserved by a process/service interruption as
    /// uncertain. This is recovery classification only; it performs no external
    /// mutation and must be followed by concrete state reconciliation.
    pub fn mark_unresolved_mutations_uncertain(&self) -> Result<usize> {
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        let rows = {
            let mut statement = transaction.prepare(
        "select distinct operation_id from kiri_runtime_mutation_intents where outcome_observed = 0 and uncertain = 0 and mutation_kind != 'cancel_shared_preparation'",
      ).map_err(RuntimeManagerError::store)?;
            let rows = statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(RuntimeManagerError::store)?;
            rows.collect::<std::result::Result<Vec<_>, _>>()
                .map_err(RuntimeManagerError::store)?
        };
        let mut count = 0usize;
        for operation_id in rows {
            let updated = transaction.execute(
        "update kiri_runtime_mutation_intents set uncertain = 1 where operation_id = ?1 and outcome_observed = 0 and uncertain = 0 and mutation_kind != 'cancel_shared_preparation'",
        [&operation_id],
      ).map_err(RuntimeManagerError::store)?;
            count += updated;
            if updated > 0 {
                let mut operation = require_operation(&transaction, &operation_id)?;
                if operation.state == "preparing" || operation.state == "cancelling" {
                    operation.state = "outcome_unknown".to_string();
                    append_event_locked(
                        &transaction,
                        &mut operation,
                        "mutation.unresolved_after_restart",
                        json!({"automaticReplayAllowed":false}),
                    )?;
                    update_operation_row(&transaction, &operation)?;
                }
            }
        }
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(count)
    }

    /// Lists unresolved or uncertain external mutation intents for concrete
    /// state reconciliation. The caller must inspect the real system; this list
    /// is never a replay instruction.
    pub fn unresolved_mutation_intents(&self, operation_id: &str) -> Result<Vec<MutationIntent>> {
        let connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let mut statement = connection.prepare(
      "select intent_id, operation_id, stage, mutation_kind, persisted_before_dispatch, outcome_observed, uncertain, automatic_replay_allowed from kiri_runtime_mutation_intents where operation_id = ?1 and outcome_observed = 0 order by created_at, intent_id",
    ).map_err(RuntimeManagerError::store)?;
        let rows = statement
            .query_map([operation_id], |row| {
                Ok(MutationIntent {
                    schema_version: SCHEMA_VERSION,
                    intent_id: row.get(0)?,
                    operation_id: row.get(1)?,
                    stage: row.get(2)?,
                    mutation_kind: row.get(3)?,
                    persisted_before_dispatch: row.get(4)?,
                    outcome_observed: row.get(5)?,
                    uncertain: row.get(6)?,
                    automatic_replay_allowed: row.get(7)?,
                })
            })
            .map_err(RuntimeManagerError::store)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(RuntimeManagerError::store)
    }

    /// Confirms cancellation only after the worker observes that no uncertain
    /// external mutation remains. Killing a process is not evidence of rollback.
    pub fn confirm_cancellation(&self, operation_id: &str) -> Result<RuntimeOperation> {
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        if has_uncertain_intent(&transaction, operation_id)? {
            return Err(RuntimeManagerError::conflict(
                "cannot confirm cancellation while an external mutation outcome is uncertain",
            ));
        }
        let unresolved_external: bool = transaction.query_row(
      "select exists(select 1 from kiri_runtime_mutation_intents where operation_id = ?1 and outcome_observed = 0 and mutation_kind != 'cancel_shared_preparation')",
      [operation_id], |row| row.get(0),
    ).map_err(RuntimeManagerError::store)?;
        if unresolved_external {
            return Err(RuntimeManagerError::conflict(
                "cannot confirm cancellation while an external mutation outcome is unobserved",
            ));
        }
        let mut operation = require_operation(&transaction, operation_id)?;
        if operation.state != "cancelling" {
            return Err(RuntimeManagerError::conflict(format!(
                "operation state {} is not awaiting cancellation confirmation",
                operation.state
            )));
        }
        transaction.execute(
      "update kiri_runtime_mutation_intents set outcome_observed = 1, uncertain = 0, resolved_at = ?2 where operation_id = ?1 and mutation_kind = 'cancel_shared_preparation' and outcome_observed = 0",
      params![operation_id, timestamp()],
    ).map_err(RuntimeManagerError::store)?;
        operation.state = "cancelled".to_string();
        append_event_locked(
            &transaction,
            &mut operation,
            "operation.cancelled",
            json!({"observedCancellation":true,"cleanupReplayed":false}),
        )?;
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(operation)
    }

    /// Retries an operation only from a known resumable state. An uncertain
    /// mutation must be reconciled from observed system state first.
    pub fn retry(&self, operation_id: &str) -> Result<RuntimeOperation> {
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        if has_uncertain_intent(&transaction, operation_id)? {
            return Err(RuntimeManagerError::conflict(
                "operation has an uncertain mutation; reconcile observed system state before retrying",
            ));
        }
        let mut operation = require_operation(&transaction, operation_id)?;
        if !matches!(
            operation.state.as_str(),
            "failed" | "cancelled" | "needs_system_action" | "reboot_required"
        ) {
            return Err(RuntimeManagerError::conflict(format!(
                "operation state {} is not retryable",
                operation.state
            )));
        }
        let retry_count: i64 = transaction.query_row(
            "select count(*) from kiri_runtime_events where operation_id = ?1 and event_type = 'operation.retry'",
            [operation_id],
            |row| row.get(0),
        ).map_err(RuntimeManagerError::store)?;
        if retry_count >= 3 {
            return Err(RuntimeManagerError::conflict(
                "operation retry limit reached; inspect diagnostics before another mutation",
            ));
        }
        let latest_retryable: Option<bool> = transaction.query_row(
            "select retryable from kiri_runtime_errors where operation_id = ?1 order by created_at desc, rowid desc limit 1",
            [operation_id],
            |row| row.get(0),
        ).optional().map_err(RuntimeManagerError::store)?;
        if operation.state == "failed" && latest_retryable == Some(false) {
            return Err(RuntimeManagerError::conflict(
                "latest observed error is not retryable",
            ));
        }
        let resumed_from = operation.stage.clone();
        if matches!(operation.stage.as_str(), "verify" | "install") {
            // A failed integrity probe invalidates and may remove the artifact.
            // Reacquisition is the correct explicit checkpoint; backward stage
            // movement is never implicit outside retry.
            operation.stage = "download".to_string();
        }
        operation.state = "preparing".to_string();
        operation.checkpoint_id = format!("checkpoint-{}", Uuid::new_v4());
        let retry_checkpoint = operation.stage.clone();
        append_event_locked(
            &transaction,
            &mut operation,
            "operation.retry",
            json!({"resumedFrom":resumed_from,"checkpoint":retry_checkpoint}),
        )?;
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(operation)
    }

    /// Persists mutation intent before any dispatcher may perform that mutation.
    pub fn begin_mutation(
        &self,
        operation_id: &str,
        stage: &str,
        mutation_kind: &str,
    ) -> Result<MutationIntent> {
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        let intent = self.begin_mutation_in(&transaction, operation_id, stage, mutation_kind)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(intent)
    }

    fn begin_mutation_in(
        &self,
        transaction: &rusqlite::Transaction<'_>,
        operation_id: &str,
        stage: &str,
        mutation_kind: &str,
    ) -> Result<MutationIntent> {
        require_operation(transaction, operation_id)?;
        let intent = MutationIntent {
            schema_version: SCHEMA_VERSION,
            intent_id: format!("intent-{}", Uuid::new_v4()),
            operation_id: operation_id.to_string(),
            stage: stage.to_string(),
            mutation_kind: mutation_kind.to_string(),
            persisted_before_dispatch: true,
            outcome_observed: false,
            uncertain: false,
            automatic_replay_allowed: false,
        };
        transaction.execute(
      "insert into kiri_runtime_mutation_intents (intent_id, operation_id, stage, mutation_kind, persisted_before_dispatch, outcome_observed, uncertain, automatic_replay_allowed) values (?1,?2,?3,?4,1,0,0,0)",
      params![intent.intent_id, intent.operation_id, intent.stage, intent.mutation_kind],
    ).map_err(RuntimeManagerError::store)?;
        Ok(intent)
    }

    pub fn complete_mutation(&self, intent_id: &str) -> Result<()> {
        let connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        connection.execute(
      "update kiri_runtime_mutation_intents set outcome_observed = 1, uncertain = 0, resolved_at = ?2 where intent_id = ?1",
      params![intent_id, timestamp()],
    ).map_err(RuntimeManagerError::store)?;
        Ok(())
    }

    pub fn mark_mutation_uncertain(&self, intent_id: &str) -> Result<()> {
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        let operation_id: String = transaction
            .query_row(
                "select operation_id from kiri_runtime_mutation_intents where intent_id = ?1",
                [intent_id],
                |row| row.get(0),
            )
            .map_err(RuntimeManagerError::store)?;
        transaction.execute(
      "update kiri_runtime_mutation_intents set uncertain = 1, resolved_at = null where intent_id = ?1",
      [intent_id],
    ).map_err(RuntimeManagerError::store)?;
        let mut operation = require_operation(&transaction, &operation_id)?;
        operation.state = "outcome_unknown".to_string();
        append_event_locked(
            &transaction,
            &mut operation,
            "mutation.outcome_unknown",
            json!({"intentId":intent_id}),
        )?;
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(())
    }

    /// Reconciliation records the externally observed result and clears the
    /// uncertain state. It never dispatches or replays the mutation itself.
    pub fn reconcile_mutation(&self, intent_id: &str, observed_outcome: &str) -> Result<()> {
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        let operation_id: String = transaction
            .query_row(
                "select operation_id from kiri_runtime_mutation_intents where intent_id = ?1",
                [intent_id],
                |row| row.get(0),
            )
            .map_err(RuntimeManagerError::store)?;
        transaction.execute(
      "update kiri_runtime_mutation_intents set outcome_observed = 1, uncertain = 0, resolved_at = ?2 where intent_id = ?1",
      params![intent_id, timestamp()],
    ).map_err(RuntimeManagerError::store)?;
        let mut operation = require_operation(&transaction, &operation_id)?;
        append_event_locked(
            &transaction,
            &mut operation,
            "mutation.reconciled",
            json!({"intentId":intent_id,"observedOutcome":observed_outcome}),
        )?;
        let pending_cancel: bool = transaction.query_row(
      "select exists(select 1 from kiri_runtime_mutation_intents where operation_id = ?1 and mutation_kind = 'cancel_shared_preparation' and outcome_observed = 0)",
      [&operation_id], |row| row.get(0),
    ).map_err(RuntimeManagerError::store)?;
        let unresolved_external: bool = transaction.query_row(
      "select exists(select 1 from kiri_runtime_mutation_intents where operation_id = ?1 and outcome_observed = 0 and mutation_kind != 'cancel_shared_preparation')",
      [&operation_id], |row| row.get(0),
    ).map_err(RuntimeManagerError::store)?;
        if pending_cancel && !unresolved_external {
            transaction.execute(
        "update kiri_runtime_mutation_intents set outcome_observed = 1, uncertain = 0, resolved_at = ?2 where operation_id = ?1 and mutation_kind = 'cancel_shared_preparation' and outcome_observed = 0",
        params![operation_id, timestamp()],
      ).map_err(RuntimeManagerError::store)?;
            operation.state = "cancelled".to_string();
            append_event_locked(
                &transaction,
                &mut operation,
                "operation.cancelled",
                json!({"observedCancellation":true,"cleanupReplayed":false,"reconciledBeforeConfirmation":true}),
            )?;
        } else {
            operation.state = if observed_outcome == "success" {
                "preparing"
            } else {
                "failed"
            }
            .to_string();
        }
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(())
    }

    /// READY is a capabilities conclusion. A binary or endpoint alone is never enough.
    pub fn mark_ready(
        &self,
        operation_id: &str,
        readiness: &ReadinessVerification,
    ) -> Result<RuntimeOperation> {
        let required = [
            "containerCreateStartExec",
            "volumeFileRoundTrip",
            "networkAttach",
            "browserCapture",
            "mediaExport",
        ];
        if !readiness.binary_present
            || !readiness.endpoint_responding
            || !readiness.capability_probes_observed
            || readiness.artifact_digest.trim().is_empty()
            || readiness.image_digest.trim().is_empty()
            || required.iter().any(|capability| {
                readiness
                    .capabilities
                    .get(*capability)
                    .and_then(Value::as_bool)
                    != Some(true)
            })
        {
            return Err(RuntimeManagerError::conflict(
                "readiness requires observed capability probes, artifact/image digests, endpoint and required capabilities",
            ));
        }
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        let mut operation = require_operation(&transaction, operation_id)?;
        if operation.state != "preparing" || operation.stage != "verify_capabilities" {
            return Err(RuntimeManagerError::conflict(format!(
                "operation state {}/{} cannot become ready",
                operation.state, operation.stage
            )));
        }
        operation.state = "ready".to_string();
        operation.stage = "verify_capabilities".to_string();
        append_event_locked(
            &transaction,
            &mut operation,
            "operation.ready",
            json!({
              "capabilities": Value::Object(readiness.capabilities.clone()),
              "artifactDigest": readiness.artifact_digest.clone(),
              "imageDigest": readiness.image_digest.clone(),
              "evidenceRefs": readiness.evidence_refs.clone(),
            }),
        )?;
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(operation)
    }

    fn persist_failure_report(
        &self,
        operation_id: &str,
        report: &RuntimeErrorReport,
        terminal_state: &str,
        event_type: &str,
    ) -> Result<()> {
        if !report.sanitized {
            return Err(RuntimeManagerError::conflict(
                "error report must be marked sanitized before persistence",
            ));
        }
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        let mut operation = require_operation(&transaction, operation_id)?;
        transaction.execute(
      "insert into kiri_runtime_errors (diagnostic_id, operation_id, code, stage, summary, observed_cause, impact, retryable, user_action, sanitized, created_at) values (?1,?2,?3,?4,?5,?6,?7,?8,?9,1,?10)",
      params![report.diagnostic_id, operation_id, report.code, report.stage, sanitize(&report.summary), sanitize(&report.observed_cause), sanitize(&report.impact), report.retryable, sanitize(&report.user_action), timestamp()],
    ).map_err(RuntimeManagerError::store)?;
        if !matches!(
            operation.state.as_str(),
            "cancelling" | "cancelled" | "outcome_unknown" | "ready"
        ) {
            operation.state = terminal_state.to_string();
        }
        operation.stage = report.stage.clone();
        if !operation.diagnostic_refs.contains(&report.diagnostic_id) {
            operation.diagnostic_refs.push(report.diagnostic_id.clone());
        }
        append_event_locked(
            &transaction,
            &mut operation,
            event_type,
            json!({"code":report.code,"diagnosticId":report.diagnostic_id}),
        )?;
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(())
    }

    pub fn fail_operation(&self, operation_id: &str, report: &RuntimeErrorReport) -> Result<()> {
        self.persist_failure_report(operation_id, report, "failed", "operation.failed")
    }

    /// Records a preparation blocker that requires user/system action rather
    /// than an automatic retry decision. The operation remains inspectable and
    /// explicitly retryable after the environment blocker is resolved.
    pub fn fail_operation_needs_system_action(
        &self,
        operation_id: &str,
        report: &RuntimeErrorReport,
    ) -> Result<()> {
        self.persist_failure_report(
            operation_id,
            report,
            "needs_system_action",
            "operation.needs_system_action",
        )
    }

    /// Records a probe-induced stall that occurred inside the real preparation
    /// worker before any external mutation. This is an observational journal
    /// event, not evidence text or a fabricated readiness fact.
    pub fn record_preparation_stall(
        &self,
        operation_id: &str,
        control_id: &str,
        stall_ms: u64,
        terminal_failure: bool,
    ) -> Result<()> {
        if control_id.trim().is_empty() || (!terminal_failure && !(1..=120_000).contains(&stall_ms))
        {
            return Err(RuntimeManagerError::conflict(
                "preparation stall journal requires a control id and bounded duration",
            ));
        }
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        let mut operation = require_operation(&transaction, operation_id)?;
        if operation.state != "preparing" {
            return Err(RuntimeManagerError::conflict(format!(
                "operation state {} cannot record a preparation stall",
                operation.state
            )));
        }
        append_event_locked(
            &transaction,
            &mut operation,
            "preparation.stall_induced",
            json!({
                "controlId": control_id,
                "stallMs": stall_ms,
                "beforeExternalMutation": true,
                "probeControlled": true,
                "terminalFailure": terminal_failure,
            }),
        )?;
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(())
    }

    /// Records the manifest/artifact selected by the RuntimeManager itself.
    /// Consumers declare interest and profile compatibility; they do not choose
    /// or duplicate REV-002 integrity pins.
    pub fn select_manifest(
        &self,
        operation_id: &str,
        matrix_version: &str,
        artifact_version: &str,
        artifact_digest: &str,
        package: &str,
    ) -> Result<RuntimeOperation> {
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        let mut operation = require_operation(&transaction, operation_id)?;
        operation.artifact_version = artifact_version.to_string();
        operation.artifact_digest = artifact_digest.to_string();
        operation.manifest_selected = format!("{matrix_version}#{package}");
        append_event_locked(
            &transaction,
            &mut operation,
            "manifest.selected",
            serde_json::json!({
                "matrixVersion": matrix_version,
                "artifactVersion": artifact_version,
                "artifactDigest": artifact_digest,
                "package": package,
            }),
        )?;
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(operation)
    }

    /// Advances the deterministic preparation pipeline. Backward movement is not
    /// implicit; retry/reconciliation must choose the correct checkpoint explicitly.
    pub fn advance_stage(
        &self,
        operation_id: &str,
        from: &str,
        to: &str,
    ) -> Result<RuntimeOperation> {
        const STAGES: [&str; 9] = [
            "detect",
            "preflight",
            "download",
            "verify",
            "install",
            "configure_os_engine",
            "start",
            "prepare_images",
            "verify_capabilities",
        ];
        let Some(from_index) = STAGES.iter().position(|stage| *stage == from) else {
            return Err(RuntimeManagerError::conflict(format!(
                "unknown source stage {from}"
            )));
        };
        let Some(to_index) = STAGES.iter().position(|stage| *stage == to) else {
            return Err(RuntimeManagerError::conflict(format!(
                "unknown target stage {to}"
            )));
        };
        if to_index != from_index + 1 {
            return Err(RuntimeManagerError::conflict(format!(
                "stage transition {from}->{to} is not deterministic forward progress"
            )));
        }
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        let mut operation = require_operation(&transaction, operation_id)?;
        if operation.state != "preparing" {
            return Err(RuntimeManagerError::conflict(format!(
                "operation state {} cannot advance preparation stage",
                operation.state
            )));
        }
        if operation.stage != from {
            return Err(RuntimeManagerError::conflict(format!(
                "operation is at stage {}, not {from}",
                operation.stage
            )));
        }
        operation.stage = to.to_string();
        append_event_locked(
            &transaction,
            &mut operation,
            "stage.advanced",
            serde_json::json!({"from":from,"to":to}),
        )?;
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(operation)
    }

    pub fn mark_reboot_required(&self, operation_id: &str) -> Result<RuntimeOperation> {
        let mut connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let transaction = transaction(&mut connection)?;
        let mut operation = require_operation(&transaction, operation_id)?;
        operation.state = "reboot_required".to_string();
        append_event_locked(
            &transaction,
            &mut operation,
            "operation.reboot_required",
            serde_json::json!({}),
        )?;
        update_operation_row(&transaction, &operation)?;
        transaction.commit().map_err(RuntimeManagerError::store)?;
        Ok(operation)
    }

    /// Exports a local, sanitized diagnostic bundle. The caller chooses the path;
    /// nothing is transmitted externally by this core.
    pub fn export_diagnostics(
        &self,
        operation_id: &str,
        directory: impl AsRef<Path>,
    ) -> Result<PathBuf> {
        let operation = self
            .get_operation(operation_id)?
            .ok_or_else(|| RuntimeManagerError::conflict("operation not found"))?;
        let events = self.read_events(operation_id, 0)?;
        let connection = self
            .connection
            .lock()
            .expect("runtime store mutex poisoned");
        let errors = query_errors(&connection, operation_id)?;
        let intents = query_intents(&connection, operation_id)?;
        drop(connection);
        let digest = sanitize_json(&json!({
          "schemaVersion": SCHEMA_VERSION,
          "contractRevision": CONTRACT_REVISION,
          "operation": operation,
          "events": events,
          "errors": errors,
          "mutationIntents": intents,
          "automaticExternalLogSharing": false,
        }));
        std::fs::create_dir_all(directory.as_ref()).map_err(RuntimeManagerError::store)?;
        let path = directory
            .as_ref()
            .join(format!("kiri-runtime-diagnostics-{operation_id}.json"));
        std::fs::write(
            &path,
            serde_json::to_vec_pretty(&digest).map_err(RuntimeManagerError::store)?,
        )
        .map_err(RuntimeManagerError::store)?;
        Ok(path)
    }
}

const SCHEMA: &str = r#"
create table if not exists kiri_runtime_operations (
  request_id text not null unique,
  operation_id text primary key,
  installation_id text not null,
  consumer_id text not null,
  contract_revision text not null,
  state text not null,
  stage text not null,
  platform text not null,
  artifact_version text not null,
  artifact_digest text not null,
  manifest_selected text not null,
  ownership text not null,
  checkpoint_id text not null,
  event_sequence integer not null,
  diagnostic_refs_json text not null,
  compatible_profile_key text not null,
  created_at text not null,
  updated_at text not null
);
create index if not exists kiri_runtime_operations_join_idx on kiri_runtime_operations(installation_id, compatible_profile_key, state);
create table if not exists kiri_runtime_requests (
  request_id text primary key not null,
  operation_id text not null references kiri_runtime_operations(operation_id) on delete cascade,
  consumer_id text not null
);
create table if not exists kiri_runtime_leases (
  lease_id text primary key,
  consumer_id text not null,
  installation_id text not null,
  operation_id text not null references kiri_runtime_operations(operation_id) on delete cascade,
  compatible_profile_key text not null,
  state text not null,
  unique(operation_id, consumer_id)
);
create table if not exists kiri_runtime_events (
  operation_id text not null references kiri_runtime_operations(operation_id) on delete cascade,
  sequence integer not null,
  event_type text not null,
  payload_json text not null,
  created_at text not null,
  primary key(operation_id, sequence)
);
create table if not exists kiri_runtime_mutation_intents (
  intent_id text primary key,
  operation_id text not null references kiri_runtime_operations(operation_id) on delete cascade,
  stage text not null,
  mutation_kind text not null,
  persisted_before_dispatch integer not null,
  outcome_observed integer not null,
  uncertain integer not null,
  automatic_replay_allowed integer not null,
  created_at text not null default '',
  resolved_at text
);
create table if not exists kiri_runtime_errors (
  diagnostic_id text primary key,
  operation_id text not null references kiri_runtime_operations(operation_id) on delete cascade,
  code text not null,
  stage text not null,
  summary text not null,
  observed_cause text not null,
  impact text not null,
  retryable integer not null,
  user_action text not null,
  sanitized integer not null,
  created_at text not null
);
"#;

// Existing journals include both original admissions and requests that joined another operation.
// Keep their first recorded binding if an older build reused a request after that operation ended.
const BACKFILL_REQUEST_BINDINGS: &str = r#"
insert or ignore into kiri_runtime_requests (request_id, operation_id, consumer_id)
select json_extract(payload_json, '$.requestId'), operation_id, json_extract(payload_json, '$.consumerId')
from kiri_runtime_events
where event_type in ('ensure_ready.started', 'ensure_ready.joined') and json_valid(payload_json)
order by rowid;

insert or ignore into kiri_runtime_requests (request_id, operation_id, consumer_id)
select request_id, operation_id, consumer_id from kiri_runtime_operations;
"#;

fn transaction(connection: &mut Connection) -> Result<rusqlite::Transaction<'_>> {
    rusqlite::Transaction::new_unchecked(connection, rusqlite::TransactionBehavior::Immediate)
        .map_err(RuntimeManagerError::store)
}

fn timestamp() -> String {
    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
fn operation_id() -> String {
    format!("operation-{}", Uuid::new_v4())
}

fn validate_request(request: &EnsureReadyRequest) -> Result<()> {
    let fields = [
        (&request.request_id, "requestId"),
        (&request.consumer_id, "consumerId"),
        (&request.installation_id, "installationId"),
        (&request.compatible_profile_key, "compatibleProfileKey"),
        (&request.platform, "platform"),
    ];
    if fields.iter().any(|(value, _)| value.trim().is_empty()) {
        return Err(RuntimeManagerError::conflict(
            "ensureReady requires durable non-empty identity and platform fields",
        ));
    }
    validate_ownership(&request.ownership).map(|_| ())
}

fn validate_ownership(value: &str) -> Result<String> {
    if matches!(
        value,
        "managed" | "external_compatible" | "external_incompatible"
    ) {
        Ok(value.to_string())
    } else {
        Err(RuntimeManagerError::conflict(
            "ownership must be managed, external_compatible or external_incompatible",
        ))
    }
}

fn insert_operation(
    transaction: &rusqlite::Transaction<'_>,
    operation: &RuntimeOperation,
) -> Result<()> {
    transaction.execute(
    "insert into kiri_runtime_operations values (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)",
    params![operation.request_id, operation.operation_id, operation.installation_id, operation.consumer_id, operation.contract_revision,
      operation.state, operation.stage, operation.platform, operation.artifact_version, operation.artifact_digest, operation.manifest_selected,
      operation.ownership, operation.checkpoint_id, operation.event_sequence, serde_json::to_string(&operation.diagnostic_refs).map_err(RuntimeManagerError::store)?,
      operation.compatible_profile_key, operation.created_at, operation.updated_at],
  ).map_err(RuntimeManagerError::store)?;
    Ok(())
}

fn update_operation_row(
    transaction: &rusqlite::Transaction<'_>,
    operation: &RuntimeOperation,
) -> Result<()> {
    transaction.execute(
    "update kiri_runtime_operations set state=?2,stage=?3,artifact_version=?4,artifact_digest=?5,manifest_selected=?6,checkpoint_id=?7,event_sequence=?8,diagnostic_refs_json=?9,updated_at=?10 where operation_id=?1",
    params![operation.operation_id, operation.state, operation.stage, operation.artifact_version, operation.artifact_digest, operation.manifest_selected, operation.checkpoint_id, operation.event_sequence,
      serde_json::to_string(&operation.diagnostic_refs).map_err(RuntimeManagerError::store)?, timestamp()],
  ).map_err(RuntimeManagerError::store)?;
    Ok(())
}

fn operation_matches_scope(operation: &RuntimeOperation, request: &EnsureReadyRequest) -> bool {
    operation.installation_id == request.installation_id
        && operation.compatible_profile_key == request.compatible_profile_key
        && operation.platform == request.platform
        && operation.ownership == request.ownership
}

fn operation_for_request(
    connection: &Connection,
    request: &EnsureReadyRequest,
) -> Result<Option<RuntimeOperation>> {
    let binding: Option<(String, String)> = connection
        .query_row(
            "select operation_id, consumer_id from kiri_runtime_requests where request_id = ?1",
            [&request.request_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(RuntimeManagerError::store)?;
    let Some((operation_id, consumer_id)) = binding else {
        return Ok(None);
    };
    let operation = require_operation(connection, &operation_id)?;
    if consumer_id != request.consumer_id || !operation_matches_scope(&operation, request) {
        return Err(RuntimeManagerError::conflict(
            "requestId is already bound to a different preparation or consumer",
        ));
    }
    Ok(Some(operation))
}

fn operation_by_id(
    connection: &Connection,
    operation_id: &str,
) -> Result<Option<RuntimeOperation>> {
    operation_query(
        connection,
        "select * from kiri_runtime_operations where operation_id = ?1",
        [operation_id],
    )
}

fn require_operation(connection: &Connection, operation_id: &str) -> Result<RuntimeOperation> {
    operation_by_id(connection, operation_id)?
        .ok_or_else(|| RuntimeManagerError::conflict("operation not found"))
}

fn operation_query<P: rusqlite::Params>(
    connection: &Connection,
    sql: &str,
    params: P,
) -> Result<Option<RuntimeOperation>> {
    connection
        .query_row(sql, params, operation_from_row)
        .optional()
        .map_err(RuntimeManagerError::store)
}

fn operation_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RuntimeOperation> {
    let refs: String = row.get(14)?;
    Ok(RuntimeOperation {
        schema_version: SCHEMA_VERSION,
        request_id: row.get(0)?,
        operation_id: row.get(1)?,
        installation_id: row.get(2)?,
        consumer_id: row.get(3)?,
        contract_revision: row.get(4)?,
        state: row.get(5)?,
        stage: row.get(6)?,
        platform: row.get(7)?,
        artifact_version: row.get(8)?,
        artifact_digest: row.get(9)?,
        manifest_selected: row.get(10)?,
        ownership: row.get(11)?,
        checkpoint_id: row.get(12)?,
        event_sequence: row.get(13)?,
        diagnostic_refs: serde_json::from_str(&refs).unwrap_or_default(),
        compatible_profile_key: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

fn select_joinable_operation(
    connection: &Connection,
    installation_id: &str,
    profile: &str,
) -> Result<Option<RuntimeOperation>> {
    operation_query(
        connection,
        "select * from kiri_runtime_operations where installation_id = ?1 and compatible_profile_key = ?2 and state in ('preparing','needs_system_action','reboot_required','ready') order by created_at limit 1",
        params![installation_id, profile],
    )
}

fn upsert_lease(
    transaction: &rusqlite::Transaction<'_>,
    operation: &RuntimeOperation,
    consumer_id: &str,
    profile: &str,
) -> Result<()> {
    transaction.execute(
    "insert into kiri_runtime_leases (lease_id,consumer_id,installation_id,operation_id,compatible_profile_key,state) values (?1,?2,?3,?4,?5,'active')
     on conflict(operation_id,consumer_id) do update set state='active', compatible_profile_key=excluded.compatible_profile_key",
    params![format!("lease-{}", Uuid::new_v4()), consumer_id, operation.installation_id, operation.operation_id, profile],
  ).map_err(RuntimeManagerError::store)?;
    Ok(())
}

fn append_event_locked(
    transaction: &rusqlite::Transaction<'_>,
    operation: &mut RuntimeOperation,
    event_type: &str,
    payload: Value,
) -> Result<()> {
    operation.event_sequence += 1;
    transaction.execute(
    "insert into kiri_runtime_events (operation_id,sequence,event_type,payload_json,created_at) values (?1,?2,?3,?4,?5)",
    params![operation.operation_id, operation.event_sequence, event_type, serde_json::to_string(&payload).map_err(RuntimeManagerError::store)?, timestamp()],
  ).map_err(RuntimeManagerError::store)?;
    Ok(())
}

fn has_uncertain_intent(connection: &Connection, operation_id: &str) -> Result<bool> {
    connection.query_row(
    "select exists(select 1 from kiri_runtime_mutation_intents where operation_id = ?1 and uncertain = 1)",
    [operation_id], |row| row.get(0),
  ).map_err(RuntimeManagerError::store)
}

fn query_errors(connection: &Connection, operation_id: &str) -> Result<Vec<Value>> {
    let mut statement = connection.prepare("select diagnostic_id, code, stage, summary, observed_cause, impact, retryable, user_action, created_at from kiri_runtime_errors where operation_id = ?1 order by created_at").map_err(RuntimeManagerError::store)?;
    let rows = statement.query_map([operation_id], |row| Ok(json!({
    "diagnosticId": row.get::<_,String>(0)?, "code": row.get::<_,String>(1)?, "stage": row.get::<_,String>(2)?,
    "summary": row.get::<_,String>(3)?, "observedCause": row.get::<_,String>(4)?, "impact": row.get::<_,String>(5)?,
    "retryable": row.get::<_,bool>(6)?, "userAction": row.get::<_,String>(7)?, "createdAt": row.get::<_,String>(8)?,
  }))).map_err(RuntimeManagerError::store)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(RuntimeManagerError::store)
}

fn query_intents(connection: &Connection, operation_id: &str) -> Result<Vec<Value>> {
    let mut statement = connection.prepare("select intent_id,stage,mutation_kind,persisted_before_dispatch,outcome_observed,uncertain,automatic_replay_allowed from kiri_runtime_mutation_intents where operation_id = ?1").map_err(RuntimeManagerError::store)?;
    let rows = statement.query_map([operation_id], |row| Ok(json!({
    "intentId":row.get::<_,String>(0)?,"stage":row.get::<_,String>(1)?,"mutationKind":row.get::<_,String>(2)?,
    "persistedBeforeDispatch":row.get::<_,bool>(3)?,"outcomeObserved":row.get::<_,bool>(4)?,
    "uncertain":row.get::<_,bool>(5)?,"automaticReplayAllowed":row.get::<_,bool>(6)?,
  }))).map_err(RuntimeManagerError::store)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(RuntimeManagerError::store)
}

fn sanitize(text: &str) -> String {
    let mut redact_next = 0usize;
    text.split_whitespace()
        .map(|word| {
            let lower = word.to_ascii_lowercase();
            let sensitive = lower.contains("token=")
                || lower.contains("password=")
                || lower.contains("secret=");
            if lower.contains("authorization:") {
                redact_next = 2;
                return "[redacted]";
            }
            if sensitive || redact_next > 0 {
                redact_next = redact_next.saturating_sub(1);
                return "[redacted]";
            }
            word
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn sanitize_json(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(sanitize(text)),
        Value::Array(items) => Value::Array(items.iter().map(sanitize_json).collect()),
        Value::Object(object) => Value::Object(
            object
                .iter()
                .map(|(key, item)| {
                    let lower = key.to_ascii_lowercase();
                    let item = if lower.contains("token")
                        || lower.contains("password")
                        || lower.contains("secret")
                    {
                        Value::String("[redacted]".to_string())
                    } else {
                        sanitize_json(item)
                    };
                    (key.clone(), item)
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(request_id: &str, consumer_id: &str) -> EnsureReadyRequest {
        EnsureReadyRequest {
            request_id: request_id.into(),
            consumer_id: consumer_id.into(),
            installation_id: "installation-1".into(),
            compatible_profile_key: "linux-x64/reviewer-profile-v1".into(),
            platform: "linux-x64".into(),
            artifact_version: "0.3.0".into(),
            artifact_digest: "digest".into(),
            manifest_selected: "matrix#linux-x64".into(),
            ownership: "managed".into(),
        }
    }

    fn readiness(
        binary: bool,
        endpoint: bool,
        probes: bool,
        volume: bool,
    ) -> ReadinessVerification {
        let mut capabilities = Map::new();
        for (name, value) in [
            ("containerCreateStartExec", true),
            ("volumeFileRoundTrip", volume),
            ("networkAttach", true),
            ("browserCapture", true),
            ("mediaExport", true),
        ] {
            capabilities.insert(name.into(), Value::Bool(value));
        }
        ReadinessVerification {
            schema_version: 1,
            binary_present: binary,
            endpoint_responding: endpoint,
            capabilities,
            artifact_digest: "artifact".into(),
            image_digest: "image".into(),
            capability_probes_observed: probes,
            evidence_refs: Vec::new(),
        }
    }

    #[test]
    fn same_request_is_idempotent_and_compatible_consumers_share_one_operation() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let first = store
            .ensure_ready(&request("request-1", "consumer-a"))
            .unwrap();
        let replay = store
            .ensure_ready(&request("request-1", "consumer-a"))
            .unwrap();
        let joined = store
            .ensure_ready(&request("request-2", "consumer-b"))
            .unwrap();
        let joined_replay = store
            .ensure_ready(&request("request-2", "consumer-b"))
            .unwrap();
        assert_eq!(first.operation_id, replay.operation_id);
        assert_eq!(first.operation_id, joined.operation_id);
        assert_eq!(joined.operation_id, joined_replay.operation_id);
        assert_eq!(store.read_events(&first.operation_id, 0).unwrap().len(), 2);
    }

    #[test]
    fn request_replay_requires_the_same_consumer_and_preparation_scope() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let original = request("request-1", "consumer-a");
        let operation = store.ensure_ready(&original).unwrap();
        for changed in [
            EnsureReadyRequest {
                consumer_id: "consumer-b".into(),
                ..original.clone()
            },
            EnsureReadyRequest {
                installation_id: "other-installation".into(),
                ..original.clone()
            },
            EnsureReadyRequest {
                compatible_profile_key: "other-profile".into(),
                ..original.clone()
            },
            EnsureReadyRequest {
                platform: "linux-arm64".into(),
                ..original.clone()
            },
            EnsureReadyRequest {
                ownership: "external_compatible".into(),
                ..original.clone()
            },
        ] {
            assert_eq!(
                store.ensure_ready(&changed).unwrap_err().code,
                "PRX_ENV_CONFLICT"
            );
        }
        let incompatible_join = EnsureReadyRequest {
            ownership: "external_compatible".into(),
            ..request("request-2", "consumer-b")
        };
        assert_eq!(
            store.ensure_ready(&incompatible_join).unwrap_err().code,
            "PRX_ENV_CONFLICT"
        );
        assert_eq!(
            store.read_events(&operation.operation_id, 0).unwrap().len(),
            1
        );
    }

    #[test]
    fn two_connections_admit_compatible_consumers_into_one_operation() {
        let directory =
            std::env::temp_dir().join(format!("kiri-request-concurrent-{}", Uuid::new_v4()));
        let path = directory.join("runtime.sqlite");
        let first_store = KiriRuntimeStore::open(&path).unwrap();
        let second_store = KiriRuntimeStore::open(&path).unwrap();
        let ready = std::sync::Barrier::new(2);
        let (first, second) = std::thread::scope(|threads| {
            let first = threads.spawn(|| {
                ready.wait();
                first_store
                    .ensure_ready(&request("request-1", "consumer-a"))
                    .unwrap()
            });
            ready.wait();
            let second = second_store
                .ensure_ready(&request("request-2", "consumer-b"))
                .unwrap();
            (first.join().unwrap(), second)
        });
        assert_eq!(first.operation_id, second.operation_id);
        assert_eq!(
            first_store
                .read_events(&first.operation_id, 0)
                .unwrap()
                .len(),
            2
        );
        drop(first_store);
        drop(second_store);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn shared_request_replays_after_reopen_without_reactivating_a_cancelled_lease() {
        let directory =
            std::env::temp_dir().join(format!("kiri-request-reopen-{}", Uuid::new_v4()));
        let path = directory.join("runtime.sqlite");
        let store = KiriRuntimeStore::open(&path).unwrap();
        let operation = store
            .ensure_ready(&request("request-1", "consumer-a"))
            .unwrap();
        let joined = request("request-2", "consumer-b");
        store.ensure_ready(&joined).unwrap();
        store.cancel_consumer("consumer-a").unwrap();
        store.cancel_consumer("consumer-b").unwrap();
        let previous_events = store.read_events(&operation.operation_id, 0).unwrap();
        drop(store);

        let reopened = KiriRuntimeStore::open(&path).unwrap();
        let restored = reopened.ensure_ready(&joined).unwrap();
        assert_eq!(restored.operation_id, operation.operation_id);
        assert_eq!(restored.state, "cancelling");
        assert_eq!(
            reopened.cancel_consumer("consumer-b").unwrap()["cancelIntentPersisted"],
            false
        );
        assert_eq!(
            reopened.read_events(&operation.operation_id, 0).unwrap(),
            previous_events
        );
        drop(reopened);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn selected_manifest_provenance_survives_store_updates() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = store.ensure_ready(&request("request-provenance", "consumer-a")).unwrap();
        store
            .select_manifest(
                &operation.operation_id,
                "matrix-version",
                "0.3.0",
                &"a".repeat(64),
                "kiri_0.3.0_amd64.deb",
            )
            .unwrap();
        store
            .advance_stage(&operation.operation_id, "detect", "preflight")
            .unwrap();
        let restored = store
            .get_operation(&operation.operation_id)
            .unwrap()
            .unwrap();
        assert_eq!(restored.artifact_version, "0.3.0");
        assert_eq!(restored.artifact_digest, "a".repeat(64));
        assert_eq!(
            restored.manifest_selected,
            "matrix-version#kiri_0.3.0_amd64.deb"
        );
    }

    #[test]
    fn migration_recovers_the_first_binding_for_a_previously_joined_request() {
        let directory =
            std::env::temp_dir().join(format!("kiri-request-migrate-{}", Uuid::new_v4()));
        let path = directory.join("runtime.sqlite");
        let store = KiriRuntimeStore::open(&path).unwrap();
        let original = request("request-1", "consumer-a");
        let joined = request("request-2", "consumer-b");
        let first = store.ensure_ready(&original).unwrap();
        store.ensure_ready(&joined).unwrap();
        store.cancel_consumer("consumer-a").unwrap();
        store.cancel_consumer("consumer-b").unwrap();

        // Before the migration, a joined request could be admitted again as an independent operation.
        store
            .connection
            .lock()
            .unwrap()
            .execute(
                "delete from kiri_runtime_requests where request_id = ?1",
                [&joined.request_id],
            )
            .unwrap();
        let duplicate = store.ensure_ready(&joined).unwrap();
        assert_ne!(duplicate.operation_id, first.operation_id);
        store
            .connection
            .lock()
            .unwrap()
            .execute_batch("drop table kiri_runtime_requests")
            .unwrap();
        drop(store);

        let migrated = KiriRuntimeStore::open(&path).unwrap();
        assert_eq!(
            migrated.ensure_ready(&original).unwrap().operation_id,
            first.operation_id
        );
        assert_eq!(
            migrated.ensure_ready(&joined).unwrap().operation_id,
            first.operation_id
        );
        assert!(
            migrated
                .get_operation(&duplicate.operation_id)
                .unwrap()
                .is_some()
        );
        drop(migrated);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn cancelling_one_consumer_preserves_shared_preparation_for_another() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = store
            .ensure_ready(&request("request-1", "consumer-a"))
            .unwrap();
        store
            .ensure_ready(&request("request-2", "consumer-b"))
            .unwrap();
        let outcome = store.cancel_consumer("consumer-a").unwrap();
        assert_eq!(outcome["stopSharedInstallation"], false);
        assert_eq!(
            store
                .get_operation(&operation.operation_id)
                .unwrap()
                .unwrap()
                .state,
            "preparing"
        );
    }

    #[test]
    fn uncertain_mutation_is_persisted_before_dispatch_and_never_replayed_by_retry() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = store
            .ensure_ready(&request("request-1", "consumer-a"))
            .unwrap();
        let intent = store
            .begin_mutation(&operation.operation_id, "install", "install_package")
            .unwrap();
        assert!(intent.persisted_before_dispatch);
        assert!(!intent.automatic_replay_allowed);
        store.mark_mutation_uncertain(&intent.intent_id).unwrap();
        let error = store.retry(&operation.operation_id).unwrap_err();
        assert_eq!(error.code, "PRX_ENV_CONFLICT");
        store
            .reconcile_mutation(&intent.intent_id, "observed_not_applied")
            .unwrap();
        assert_eq!(
            store.retry(&operation.operation_id).unwrap().state,
            "preparing"
        );
    }

    #[test]
    fn binary_and_endpoint_alone_do_not_mark_ready() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = store
            .ensure_ready(&request("request-1", "consumer-a"))
            .unwrap();
        assert!(
            store
                .mark_ready(&operation.operation_id, &readiness(true, true, true, true))
                .is_err(),
            "READY before verify_capabilities is impossible"
        );
        for (from, to) in [
            ("detect", "preflight"),
            ("preflight", "download"),
            ("download", "verify"),
            ("verify", "install"),
            ("install", "configure_os_engine"),
            ("configure_os_engine", "start"),
            ("start", "prepare_images"),
            ("prepare_images", "verify_capabilities"),
        ] {
            store
                .advance_stage(&operation.operation_id, from, to)
                .unwrap();
        }
        assert!(
            store
                .mark_ready(&operation.operation_id, &readiness(true, true, false, true))
                .is_err()
        );
        assert!(
            store
                .mark_ready(&operation.operation_id, &readiness(true, true, true, false))
                .is_err()
        );
        let ready = store
            .mark_ready(&operation.operation_id, &readiness(true, true, true, true))
            .unwrap();
        assert_eq!(ready.state, "ready");
    }

    #[test]
    fn diagnostics_export_is_local_and_sanitized() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = store
            .ensure_ready(&request("request-1", "consumer-a"))
            .unwrap();
        store
            .fail_operation(
                &operation.operation_id,
                &RuntimeErrorReport {
                    schema_version: 1,
                    code: "PRX_ENV_DOWNLOAD_HTTP".into(),
                    operation_id: operation.operation_id.clone(),
                    stage: "download".into(),
                    summary: "download failed token=abc".into(),
                    observed_cause: "HTTP 403 authorization: bearer abc".into(),
                    impact: "not ready".into(),
                    retryable: false,
                    user_action: "check network password=abc".into(),
                    diagnostic_id: "diag-1".into(),
                    sanitized: true,
                },
            )
            .unwrap();
        let directory = std::env::temp_dir().join(format!("kiri-diag-{}", Uuid::new_v4()));
        let path = store
            .export_diagnostics(&operation.operation_id, &directory)
            .unwrap();
        let content = std::fs::read_to_string(path).unwrap();
        assert!(!content.contains("token=abc"));
        assert!(!content.contains("bearer abc"));
        assert!(!content.contains("password=abc"));
        assert!(content.contains("[redacted]"));
    }

    #[test]
    fn cancellation_is_confirmed_only_without_uncertain_mutation() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = store
            .ensure_ready(&request("request-cancel", "consumer"))
            .unwrap();
        assert_eq!(
            store.cancel_consumer("consumer").unwrap()["stopSharedInstallation"],
            true
        );
        let confirmed = store.confirm_cancellation(&operation.operation_id).unwrap();
        assert_eq!(confirmed.state, "cancelled");
    }

    #[test]
    fn cancelling_terminal_operation_does_not_rewrite_terminal_state() {
        let store = KiriRuntimeStore::open_in_memory().unwrap();
        let operation = store
            .ensure_ready(&request("request-terminal", "consumer"))
            .unwrap();
        store
            .fail_operation(
                &operation.operation_id,
                &RuntimeErrorReport {
                    schema_version: SCHEMA_VERSION,
                    code: "PRX_ENV_CAPABILITY_FAILED".into(),
                    operation_id: operation.operation_id.clone(),
                    stage: "verify_capabilities".into(),
                    summary: "failure".into(),
                    observed_cause: "test".into(),
                    impact: "test".into(),
                    retryable: true,
                    user_action: "retry".into(),
                    diagnostic_id: "diag-terminal".into(),
                    sanitized: true,
                },
            )
            .unwrap();
        let outcome = store.cancel_consumer("consumer").unwrap();
        assert_eq!(outcome["stopSharedInstallation"], false);
        assert_eq!(
            store
                .get_operation(&operation.operation_id)
                .unwrap()
                .unwrap()
                .state,
            "failed"
        );
    }
}
