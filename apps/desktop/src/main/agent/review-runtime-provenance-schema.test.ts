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

it("migrates the legacy agent_reviews foreign key shape to review_runs", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    create table workspaces (
      id text primary key,
      root_path text not null unique,
      display_name text not null,
      is_git_repository integer not null default 0,
      last_opened_at text not null,
      created_at text not null
    );
    create table agent_sessions (
      id text primary key,
      workspace_id text not null references workspaces(id) on delete cascade,
      title text not null,
      cwd text not null,
      status text not null,
      created_at text not null,
      updated_at text not null
    );
    create table agent_reviews (
      id text primary key,
      session_id text,
      workspace_id text,
      cwd text not null,
      depth text not null,
      status text not null,
      summary text not null,
      issues_json text not null,
      created_at text not null
    );
    create table agent_review_runtime_provenance (
      review_id text primary key references agent_reviews(id) on delete cascade,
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
    );`);
  migrateDatabase(db);
  const fk = db.prepare("PRAGMA foreign_key_list(agent_review_runtime_provenance)").all() as Array<{
    table: string;
    from: string;
  }>;
  expect(fk).toEqual(
    expect.arrayContaining([expect.objectContaining({ table: "review_runs", from: "review_id" })]),
  );
  expect(fk.some((entry) => entry.table === "agent_reviews")).toBe(false);
  const columns = db.prepare("PRAGMA table_xinfo(agent_review_runtime_provenance)").all() as Array<{
    name: string;
  }>;
  expect(columns.map((column) => column.name)).toEqual(
    expect.arrayContaining([
      "review_id",
      "consumer_id",
      "operation_id",
      "runtime_event_refs_json",
      "diagnostic_refs_json",
      "lease_cancel_outcome_json",
      "preparation_failure_kind",
    ]),
  );
  db.close();
});

it("keeps the review_runs foreign key shape stable on a fresh database", () => {
  const db = new DatabaseSync(":memory:");
  migrateDatabase(db);
  const fk = db.prepare("PRAGMA foreign_key_list(agent_review_runtime_provenance)").all() as Array<{
    table: string;
    from: string;
  }>;
  expect(fk).toEqual(
    expect.arrayContaining([expect.objectContaining({ table: "review_runs", from: "review_id" })]),
  );
  db.close();
});
