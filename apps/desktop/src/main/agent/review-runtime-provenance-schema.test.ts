import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp/modus-test" } }));

import { migrateDatabase } from "../db/database";

it("creates the durable runtime provenance table for product reviews", () => {
  const db = new DatabaseSync(":memory:");
  migrateDatabase(db);
  const columns = db.prepare("PRAGMA table_xinfo(agent_review_runtime_provenance)").all() as Array<{
    name: string;
  }>;
  expect(columns.map((column) => column.name)).toEqual(
    expect.arrayContaining([
      "review_id",
      "consumer_id",
      "operation_id",
      "artifact_version",
      "artifact_digest",
      "manifest_selected",
      "runtime_event_refs_json",
      "diagnostic_refs_json",
      "lease_cancel_outcome_json",
      "runtime_ready_observed_before_review_start",
      "local_execution_fallback_observed",
      "local_analysis_label",
      "preparation_failure_kind",
    ]),
  );
  db.close();
});
