import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrateDatabase } from "../../db/database";

const { userDataPath } = vi.hoisted(() => ({ userDataPath: { current: "" } }));

vi.mock("electron", () => ({ app: { getPath: () => userDataPath.current } }));

let root: string;
let db: DatabaseSync;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "modus-adaptive-slice2-"));
  userDataPath.current = join(root, "userData");
  mkdirSync(userDataPath.current, { recursive: true });
  const { getDatabase } = await import("../../db/database");
  db = getDatabase();
});

afterAll(() => {
  try {
    db.close();
  } catch {
    // ignore
  }
  rmSync(root, { recursive: true, force: true });
});

describe("adaptive slice 2 persistence", () => {
  it("migrates adaptive tables on a fresh database", () => {
    const isolated = new DatabaseSync(":memory:");
    migrateDatabase(isolated);
    const tables = (
      isolated
        .prepare(
          `select name from sqlite_master where type='table' and name in
           ('project_model_edges','project_model_snapshots','harness_failure_blacklist','harness_promotions')`,
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(tables.sort()).toEqual([
      "harness_failure_blacklist",
      "harness_promotions",
      "project_model_edges",
      "project_model_snapshots",
    ]);
    const blacklistColumns = isolated
      .prepare("PRAGMA table_info(harness_failure_blacklist)")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(blacklistColumns).toContain("revision_kind");
    expect(blacklistColumns).toContain("revision");
  });

  it("upserts soft blacklist entries and clears/expires them", async () => {
    db.prepare(
      `insert or ignore into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
       values ('ws1', '/tmp/ws1', 'WS', 1, ?, ?)`,
    ).run(new Date().toISOString(), new Date().toISOString());

    const {
      upsertFailureBlacklistEntry,
      listActiveFailureBlacklist,
      clearFailureBlacklist,
      failureBlacklistEntryMatchesRevisionScope,
      listAvoidedStrategyCodesFromBlacklist,
      expireStaleFailureBlacklist,
    } = await import("./failure-blacklist");

    const entry = upsertFailureBlacklistEntry({
      workspaceId: "ws1",
      strategyCode: "same_edit_retry",
      revisionScope: { kind: "revision", revision: "rev1" },
      sourceRunId: "run1",
      now: "2026-01-01T00:00:00.000Z",
      ttlMs: 60_000,
    });
    expect(entry?.hitCount).toBe(1);
    expect(entry?.revisionKind).toBe("revision");
    expect(entry?.revision).toBe("rev1");
    expect(
      entry &&
        failureBlacklistEntryMatchesRevisionScope(entry, { kind: "revision", revision: "rev1" }),
    ).toBe(true);
    expect(
      entry &&
        failureBlacklistEntryMatchesRevisionScope(entry, { kind: "revision", revision: "rev2" }),
    ).toBe(false);
    expect(entry && failureBlacklistEntryMatchesRevisionScope(entry, { kind: "unknown" })).toBe(
      false,
    );
    expect(
      listAvoidedStrategyCodesFromBlacklist("ws1", "2026-01-01T00:00:30.000Z", {
        kind: "revision",
        revision: "rev1",
      }),
    ).toEqual(["same_edit_retry"]);
    expect(
      listAvoidedStrategyCodesFromBlacklist("ws1", "2026-01-01T00:00:30.000Z", {
        kind: "revision",
        revision: "rev2",
      }),
    ).toEqual([]);
    expect(
      listAvoidedStrategyCodesFromBlacklist("ws1", "2026-01-01T00:00:30.000Z", {
        kind: "workspace_unscoped",
      }),
    ).toEqual([]);
    const firstListed = listActiveFailureBlacklist("ws1", "2026-01-01T00:00:30.000Z")[0];
    expect(firstListed?.hitCount).toBe(1);
    expect(firstListed?.revisionKind).toBe("revision");
    expect(firstListed?.revision).toBe("rev1");
    upsertFailureBlacklistEntry({
      workspaceId: "ws1",
      strategyCode: "same_edit_retry",
      revisionScope: { kind: "revision", revision: "rev1" },
      now: "2026-01-01T00:00:10.000Z",
      ttlMs: 60_000,
    });
    expect(listActiveFailureBlacklist("ws1", "2026-01-01T00:00:30.000Z")[0]?.hitCount).toBe(2);

    expect(expireStaleFailureBlacklist("ws1", "2026-01-01T00:02:00.000Z")).toBe(1);
    expect(listActiveFailureBlacklist("ws1", "2026-01-01T00:02:00.000Z")).toEqual([]);

    const { failureAttemptSignature } = await import("./failure-intelligence");
    db.prepare(
      `insert into harness_failure_blacklist
        (id, workspace_id, signature, strategy_code, hypothesis_code, hit_count,
         first_seen_at, last_seen_at, expires_at, status, source_run_id)
       values ('legacy-null', 'ws1', ?, 'legacy_retry', null, 1, ?, ?, ?, 'active', null)`,
    ).run(
      failureAttemptSignature({ strategyCode: "legacy_retry" }),
      "2026-01-02T00:00:00.000Z",
      "2026-01-02T00:00:00.000Z",
      "2026-01-03T00:00:00.000Z",
    );

    db.prepare(
      `insert into harness_failure_blacklist
        (id, workspace_id, signature, strategy_code, hypothesis_code, hit_count,
         first_seen_at, last_seen_at, expires_at, status, source_run_id)
       values ('legacy-raw-revision', 'ws1', ?, 'legacy_raw_retry', null, 1, ?, ?, ?, 'active', null)`,
    ).run(
      failureAttemptSignature({ strategyCode: "legacy_raw_retry", revision: "abc123" }),
      "2026-01-02T00:00:00.000Z",
      "2026-01-02T00:00:00.000Z",
      "2026-01-03T00:00:00.000Z",
    );
    expect(
      listAvoidedStrategyCodesFromBlacklist("ws1", "2026-01-02T00:00:01.000Z", {
        kind: "revision",
        revision: "abc123",
      }),
    ).toEqual([]);

    upsertFailureBlacklistEntry({
      workspaceId: "ws1",
      strategyCode: "blind_retry",
      revisionScope: { kind: "workspace_unscoped" },
      now: "2026-01-02T00:00:00.000Z",
      ttlMs: 86_400_000,
    });
    expect(
      listAvoidedStrategyCodesFromBlacklist("ws1", "2026-01-02T00:00:01.000Z", {
        kind: "workspace_unscoped",
      }),
    ).toEqual([]);
    expect(
      listAvoidedStrategyCodesFromBlacklist("ws1", "2026-01-02T00:00:01.000Z", {
        kind: "revision",
        revision: "rev2",
      }),
    ).toEqual([]);
    expect(
      listAvoidedStrategyCodesFromBlacklist("ws1", "2026-01-02T00:00:01.000Z", {
        kind: "unknown",
      }),
    ).toEqual([]);
    const legacyRows = listActiveFailureBlacklist("ws1", "2026-01-02T00:00:01.000Z");
    expect(
      legacyRows.find((row) => row.strategyCode === "legacy_retry")?.revisionKind,
    ).toBeUndefined();
    expect(legacyRows.find((row) => row.strategyCode === "blind_retry")?.revisionKind).toBe(
      "workspace_unscoped",
    );
    expect(legacyRows.find((row) => row.strategyCode === "blind_retry")?.revision).toBeUndefined();
    expect(clearFailureBlacklist("ws1", { strategyCode: "blind_retry" })).toBe(1);
    expect(
      new Set(
        listActiveFailureBlacklist("ws1", "2026-01-02T00:00:01.000Z").map(
          (blacklistEntry) => blacklistEntry.strategyCode,
        ),
      ),
    ).toEqual(new Set(["legacy_retry", "legacy_raw_retry"]));
  });

  it("requires user confirmation for promotion and never writes skills", async () => {
    db.prepare(
      `insert or ignore into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
       values ('ws2', '/tmp/ws2', 'WS2', 1, ?, ?)`,
    ).run(new Date().toISOString(), new Date().toISOString());

    const { evaluatePromotionEligibility, promoteHarnessInsight, listHarnessPromotions } =
      await import("./harness-learning-promotion");

    const insight = {
      id: "insight-1",
      kind: "repeated_failures" as const,
      claim: "Same strategy fails repeatedly",
      recommendation: "Prefer reformulation after two failures",
      hypothesis: true as const,
      period: { since: "2026-01-01", until: "2026-01-08" },
      sampleCount: 5,
      confidence: "high" as const,
      limitations: ["local only"],
      sourceRefs: [{ runId: "r1" }, { runId: "r2" }, { runId: "r3" }],
    };

    expect(evaluatePromotionEligibility(insight).eligible).toBe(true);
    const denied = promoteHarnessInsight({
      workspaceId: "ws2",
      insight,
      confirmedByUser: false,
    });
    expect(denied.ok).toBe(false);

    const promoted = promoteHarnessInsight({
      workspaceId: "ws2",
      insight,
      confirmedByUser: true,
      now: "2026-01-09T00:00:00.000Z",
    });
    expect(promoted.ok).toBe(true);
    if (promoted.ok) expect(promoted.record.status).toBe("promoted");
    expect(listHarnessPromotions("ws2")[0]?.status).toBe("promoted");

    const setting = db
      .prepare(`select value from app_settings where key = ?`)
      .get("harness.promotion.repeated_failures:ws2") as { value: string } | undefined;
    expect(setting?.value).toContain("insight-1");
    const parsed = JSON.parse(setting?.value ?? "{}") as {
      policy?: { effects?: Array<{ op: string; codes?: string[] }> };
    };
    expect(parsed.policy?.effects?.[0]?.op).toBe("add_avoid_strategies");
    expect(parsed.policy?.effects?.[0]?.codes).toEqual(["same_edit_retry", "blind_retry"]);

    const { loadPromotedPolicies } = await import("./promoted-policy-store");
    const loaded = loadPromotedPolicies("ws2");
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.kind).toBe("repeated_failures");
  });

  it("persists project model edges and uses them for impact", async () => {
    db.prepare(
      `insert or ignore into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
       values ('ws3', '/tmp/ws3', 'WS3', 1, ?, ?)`,
    ).run(new Date().toISOString(), new Date().toISOString());

    const projectRevision = "a".repeat(40);
    const {
      upsertProjectModelDiscoveries,
      upsertProjectModelChangedPaths,
      estimateProjectImpactWithStore,
      listProjectModelEdges,
    } = await import("./project-model-store");

    expect(
      upsertProjectModelDiscoveries({
        workspaceId: "ws3",
        revision: projectRevision,
        hits: [{ path: "apps/desktop/src/main/agent/runtime.ts", symbol: "prompt" }],
      }),
    ).toBe(1);
    upsertProjectModelChangedPaths({
      workspaceId: "ws3",
      revision: projectRevision,
      paths: ["apps/desktop/src/main/agent/runtime.ts"],
    });
    expect(listProjectModelEdges("ws3", projectRevision).length).toBeGreaterThanOrEqual(1);

    const estimate = estimateProjectImpactWithStore("ws3", {
      revision: projectRevision,
      changedPaths: [],
    });
    expect(estimate.reasonCodes).toContain("stored_edges_used");
    expect(estimate.blastRadius).not.toBe("unknown");

    const { createProjectModelContextSource } = await import(
      "../../context/project-model-context-source"
    );
    const candidates = await createProjectModelContextSource().retrieve({
      workspaceId: "ws3",
      inbox: false,
      query: "agent runtime prompt",
      contextPaths: [],
      contextSymbols: [],
      git: { head: projectRevision, changedPaths: [] },
      projectModelRevision: projectRevision,
      sessionId: "project-model-hit-session",
    });
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates[0]?.id).toContain(`project-model:${projectRevision}:`);
  });

  it("keeps project model discoveries visible when changed edges exceed the context limit", async () => {
    db.prepare(
      `insert or ignore into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
       values ('ws4', '/tmp/ws4', 'WS4', 1, ?, ?)`,
    ).run(new Date().toISOString(), new Date().toISOString());

    const projectRevision = "b".repeat(40);
    const discoveryPath = "src/starvation-target.ts";
    const {
      upsertProjectModelDiscoveries,
      upsertProjectModelChangedPaths,
      estimateProjectImpactWithStore,
    } = await import("./project-model-store");
    const { createProjectModelContextSource, PROJECT_MODEL_CONTEXT_EDGE_LIMIT } = await import(
      "../../context/project-model-context-source"
    );

    expect(
      upsertProjectModelDiscoveries({
        workspaceId: "ws4",
        revision: projectRevision,
        hits: [{ path: discoveryPath }],
        now: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(1);
    upsertProjectModelChangedPaths({
      workspaceId: "ws4",
      revision: projectRevision,
      paths: Array.from(
        { length: PROJECT_MODEL_CONTEXT_EDGE_LIMIT + 1 },
        (_, index) => `src/changed-${index}.ts`,
      ),
      now: "2026-01-01T00:01:00.000Z",
    });

    const candidates = await createProjectModelContextSource().retrieve({
      workspaceId: "ws4",
      inbox: false,
      query: "starvation target",
      contextPaths: [],
      contextSymbols: [],
      git: { head: projectRevision, changedPaths: [] },
      projectModelRevision: projectRevision,
      sessionId: "project-model-starvation-session",
    });
    expect(candidates.some((candidate) => candidate.id.endsWith(`:${discoveryPath}`))).toBe(true);

    const estimate = estimateProjectImpactWithStore("ws4", {
      revision: projectRevision,
      changedPaths: [],
    });
    expect(estimate.unknownReasons).not.toContain("no_codegraph_edges");
  });

  it("keeps CodeGraph edges and reads revision-coherent after edit, checkout, and branch switch", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "modus-c5-project-model-"));
    const git = (...args: string[]): string =>
      execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
    try {
      git("init", "-q");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "Modus Test");
      writeFileSync(join(cwd, "tracked.txt"), "base\n");
      git("add", "tracked.txt");
      git("commit", "-qm", "initial");
      db.prepare(
        `insert or ignore into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
         values ('ws-c5', ?, 'WS C5', 1, ?, ?)`,
      ).run(cwd, new Date().toISOString(), new Date().toISOString());

      const { resolveProjectModelRevision } = await import("./project-model-revision");
      const {
        upsertProjectModelDiscoveries,
        upsertProjectModelChangedPaths,
        listProjectModelEdges,
      } = await import("./project-model-store");
      const { createProjectModelContextSource } = await import(
        "../../context/project-model-context-source"
      );
      const readPaths = async (revision: string, head: string) =>
        (
          await createProjectModelContextSource().retrieve({
            workspaceId: "ws-c5",
            inbox: false,
            query: "tracked",
            contextPaths: [],
            contextSymbols: [],
            git: { head, changedPaths: [] },
            projectModelRevision: revision,
            sessionId: "c5-session",
          })
        ).map((candidate) => candidate.id);

      const clean = await resolveProjectModelRevision(cwd);
      expect(clean).toBeDefined();
      if (!clean) throw new Error("missing clean revision");
      upsertProjectModelDiscoveries({
        workspaceId: "ws-c5",
        revision: clean.revision,
        hits: [{ path: "tracked.txt" }],
      });
      expect((await readPaths(clean.revision, clean.head)).length).toBeGreaterThan(0);

      writeFileSync(join(cwd, "tracked.txt"), "edited\n");
      const edited = await resolveProjectModelRevision(cwd);
      expect(edited?.head).toBe(clean.head);
      expect(edited?.revision).not.toBe(clean.revision);
      if (!edited) throw new Error("missing edited revision");
      expect(await readPaths(edited.revision, edited.head)).toEqual([]);
      upsertProjectModelChangedPaths({
        workspaceId: "ws-c5",
        revision: edited.revision,
        paths: ["tracked.txt"],
      });
      expect(
        listProjectModelEdges("ws-c5", edited.revision).some(
          (edge) => edge.kind === "changed" && edge.fromPath === "tracked.txt",
        ),
      ).toBe(true);

      git("checkout", "--", "tracked.txt");
      const restored = await resolveProjectModelRevision(cwd);
      expect(restored?.revision).toBe(clean.revision);
      expect((await readPaths(clean.revision, clean.head)).length).toBeGreaterThan(0);

      git("checkout", "-qb", "c5-branch");
      writeFileSync(join(cwd, "tracked.txt"), "branch\n");
      git("add", "tracked.txt");
      git("commit", "-qm", "branch change");
      const branch = await resolveProjectModelRevision(cwd);
      expect(branch?.revision).not.toBe(clean.revision);
      if (!branch) throw new Error("missing branch revision");
      expect(await readPaths(branch.revision, branch.head)).toEqual([]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
