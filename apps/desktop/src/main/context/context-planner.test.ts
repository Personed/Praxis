import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CHATS_WORKSPACE_ID } from "../../shared/contracts";
import * as projectModel from "../agent/harness/project-model-store";
import { getDatabase } from "../db/database";
import { RERANK03_MODEL } from "../local-models/manifest";
import { setTurnToolFilter } from "../local-models/turn-tool-filter";
import * as memory from "../memory/project-memory-service";
import { warmMemoryIndex } from "../memory/semantic-memory";
import {
  CONTEXT_PLANNER_LOCAL_RESULT_LIMIT,
  type ContextCandidate,
  type ContextCandidateSource,
  type ContextPlannerInput,
  diagnoseTurnContext,
  planTurnContext,
} from "./context-planner";
import { createProjectModelContextSource } from "./project-model-context-source";

const testState = vi.hoisted(() => ({ userDataPath: "" }));
let root: string;
let db: DatabaseSync;

// The Electron mock is hoisted by Vitest and supplies a per-suite SQLite file.
vi.mock("electron", () => ({ app: { getPath: () => testState.userDataPath } }));

const ownerA = {
  workspaceId: "ws-a",
  sessionId: "session-a",
  runId: "run-a",
  userMessageId: "msg-a",
  cwd: "/a",
};
const ownerB = {
  workspaceId: "ws-b",
  sessionId: "session-b",
  runId: "run-b",
  userMessageId: "msg-b",
  cwd: "/b",
};
const now = "2026-09-25T12:00:00.000Z";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "modus-context-planner-"));
  testState.userDataPath = root;
  db = getDatabase();
  const workspaces: Array<[string, string, string]> = [
    ["ws-a", "/a", "A"],
    ["ws-b", "/b", "B"],
    [CHATS_WORKSPACE_ID, "/inbox", "Inbox"],
  ];
  for (const [id, path, label] of workspaces) {
    db.prepare(`insert into workspaces (id, root_path, display_name, is_git_repository, last_opened_at, created_at)
      values (?, ?, ?, 0, ?, ?)`).run(id, path, label, now, now);
  }
  db.prepare(`insert into agent_sessions (id, workspace_id, title, cwd, status, created_at, updated_at)
    values (?, ?, ?, ?, 'idle', ?, ?), (?, ?, ?, ?, 'idle', ?, ?), (?, ?, ?, ?, 'idle', ?, ?)`).run(
    "session-a",
    "ws-a",
    "A chat",
    "/a",
    now,
    now,
    "session-b",
    "ws-b",
    "B chat",
    "/b",
    now,
    now,
    "session-inbox",
    CHATS_WORKSPACE_ID,
    "Inbox",
    "/inbox",
    now,
    now,
  );
  db.prepare(`insert into agent_sessions (id, workspace_id, title, cwd, status, parent_session_id,
    subagent_worktree_path, subagent_integration_status, created_at, updated_at)
    values (?, ?, ?, ?, 'idle', ?, ?, 'running', ?, ?)`).run(
    "session-worktree",
    "ws-a",
    "Child worktree",
    "/a/.worktree",
    "session-a",
    "/a/.worktree",
    now,
    now,
  );
  db.prepare(`insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at, completed_at)
    values (?, ?, ?, ?, 'completed', ?, ?), (?, ?, ?, ?, 'completed', ?, ?), (?, ?, ?, ?, 'completed', ?, ?),
      (?, ?, ?, ?, 'completed', ?, ?)`).run(
    "run-a",
    "session-a",
    "msg-a",
    "A request",
    now,
    now,
    "run-b",
    "session-b",
    "msg-b",
    "B request",
    now,
    now,
    "run-inbox",
    "session-inbox",
    "msg-inbox",
    "Inbox request",
    now,
    now,
    "run-worktree",
    "session-worktree",
    "msg-worktree",
    "Child request",
    now,
    now,
  );
});

beforeEach(() => {
  db.exec("delete from project_memory_records; delete from project_memory_settings;");
});

afterAll(() => {
  db?.close();
  rmSync(root, { recursive: true, force: true });
});

function propose(
  title: string,
  claim: string,
  options: Partial<Pick<memory.ProjectMemoryProposalInput, "scope" | "category" | "evidence">> = {},
  owner = ownerA,
) {
  return memory.proposeProjectMemory(
    {
      scope: options.scope ?? "project",
      category: options.category ?? "decision",
      title,
      claim,
      evidence: options.evidence ?? [{ kind: "run" }],
    },
    owner,
  );
}

function finalize(owner = ownerA): void {
  memory.finalizeProjectMemoryRun({
    sessionId: owner.sessionId,
    runId: owner.runId,
    outcome: "completed",
  });
}

function plannerInput(overrides: Partial<ContextPlannerInput> = {}): ContextPlannerInput {
  return {
    workspaceId: "ws-a",
    inbox: false,
    query: "cache key normalization",
    contextPaths: [],
    contextSymbols: [],
    git: { changedPaths: [] },
    sessionId: "session-a",
    ...overrides,
  };
}

function source(sourceId: string, candidates: ContextCandidate[]): ContextCandidateSource {
  return { sourceId, retrieve: async () => candidates };
}

describe("local semantic recall", () => {
  function vector(axis: number) {
    const v = new Float32Array(RERANK03_MODEL.dimensions);
    v[axis] = 1;
    return v;
  }
  const input = () => plannerInput({ query: "How long can a visitor remain signed in?" });
  const count = () =>
    Number(db.prepare("select count(*) as n from project_memory_vectors").get()?.n);
  function insert(id: string, title: string, owner = "ws-a", created = now) {
    db.prepare(`insert into project_memory_records
      (id,scope,workspace_id,category,title,claim,status,verification,created_at,updated_at,dedupe_key)
      values (?,'project',?,'decision',?,?,'active','agent_observed',?,?,?)`).run(
      id,
      owner,
      title,
      `Context ${id}`,
      created,
      created,
      id,
    );
  }
  function provider() {
    const embed = vi.fn(
      async (texts: string[], query: boolean): Promise<Float32Array[]> =>
        texts.map((t) => vector(query || t.startsWith("Session") ? 0 : 1)),
    );
    const ready = vi.fn(() => true);
    setTurnToolFilter({
      enabled: ready,
      memory: { embed, ready, loaded: ready },
      warm: vi.fn(),
      select: vi.fn(),
    });
    return { embed, ready };
  }
  afterEach(() => setTurnToolFilter(null));

  it("indexes only eligible records and retrieves an older decision by meaning after a cold turn", async () => {
    const api = provider();
    insert("old", "Session lifetime", "ws-a", "2023-01-01T00:00:00Z");
    insert("private", "Session from another workspace", "ws-b");
    insert("expired", "Session expired");
    insert("wrong", "Session revision");
    insert("draft", "Session draft");
    db.exec(`update project_memory_records set valid_until='2000-01-01' where id='expired';
      update project_memory_records set valid_revision='different' where id='wrong';
      update project_memory_records set status='obsolete' where id='draft'`);
    for (let i = 0; i < 161; i++) insert(`unrelated${i}`, "Build cache");
    expect((await planTurnContext(input())).memoryIds).not.toContain("old");
    await warmMemoryIndex(input());
    expect(count()).toBe(162);
    expect(JSON.stringify(api.embed.mock.calls)).not.toMatch(/private|expired|revision|draft/);
    api.embed.mockClear();
    const first = await diagnoseTurnContext(input());
    expect(first.selectedIds[0]).toBe("old");
    expect(first.ranked[0]).toMatchObject({ id: "old", retrievalChannel: "semantic" });
    expect(first.rankedIds).toHaveLength(CONTEXT_PLANNER_LOCAL_RESULT_LIMIT);
    expect(api.embed.mock.calls).toEqual([[[input().query], true]]);
    expect((await planTurnContext({ ...input(), excludeIds: ["old"] })).memoryIds).not.toContain(
      "old",
    );
    expect((await planTurnContext({ ...input(), inbox: true })).memoryIds).toEqual([]);
    expect((await planTurnContext({ ...input(), tokenBudget: 0 })).memoryIds).toEqual([]);
    db.exec(
      "insert into project_memory_evidence(id,memory_id,kind,path) values ('ep','unrelated0','file','src/api.ts')",
    );
    const linked = await diagnoseTurnContext({ ...input(), contextPaths: ["src/api.ts"] });
    expect(linked.ranked[0]).toMatchObject({
      id: "unrelated0",
      retrievalChannel: "exact-evidence",
    });
    expect(linked.ranked[1]).toMatchObject({ id: "old", retrievalChannel: "semantic" });
    api.ready.mockReturnValue(false);
    expect((await planTurnContext(input())).memoryIds).not.toContain("old");
  });

  it("revokes stale vectors, never resurrects a changed record and respects disabled memory", async () => {
    const api = provider();
    insert("key", "Session policy");
    api.embed.mockImplementationOnce(async (texts) => {
      db.exec("update project_memory_records set title='Revised' where id='key'");
      return texts.map(() => vector(0));
    });
    await warmMemoryIndex(input());
    expect(count()).toBe(0);
    await warmMemoryIndex(input());
    expect(count()).toBe(1);
    db.exec("update project_memory_records set claim='New content' where id='key'");
    expect(count()).toBe(0);
    await warmMemoryIndex(input());
    expect(count()).toBe(1);
    db.exec("delete from project_memory_records where id='key'");
    expect(count()).toBe(0);
    insert("key2", "Session policy");
    memory.setProjectMemoryEnabled({
      scope: { kind: "project", workspaceId: "ws-a" },
      enabled: false,
    });
    await warmMemoryIndex(input());
    expect(count()).toBe(0);
    expect((await planTurnContext(input())).memoryIds).toEqual([]);
  });

  it("rebuilds stale model entries and waits for all candidates before breaking ties", async () => {
    const { embed } = provider();
    insert("old", "Session lifetime");
    insert("new", "Session policy");
    await warmMemoryIndex(input());
    db.exec("update project_memory_vectors set model_key='obsolete' where memory_id='old'");
    embed.mockClear();
    const result = await diagnoseTurnContext(input());
    expect(result.ranked.some((r) => r.retrievalChannel === "semantic")).toBe(false);
    await warmMemoryIndex(input());
    expect(embed.mock.calls.filter(([, query]) => !query)).toEqual([
      [["Session lifetime", "Context old"], false],
    ]);
    expect(count()).toBe(2);
    db.exec("update project_memory_vectors set title_vector=x'00' where memory_id='old'");
    const invalid = await diagnoseTurnContext(input());
    expect(invalid.ranked.some((r) => r.retrievalChannel === "semantic")).toBe(false);
    await warmMemoryIndex(input());
    expect(
      db
        .prepare(
          "select length(title_vector) as bytes from project_memory_vectors where memory_id='old'",
        )
        .get()?.bytes,
    ).toBe(4 * RERANK03_MODEL.dimensions);
  });

  it("rechecks scope and settings after async inference and before writing or scoring", async () => {
    const { embed } = provider();
    insert("active", "Session lifetime");
    const disable = () =>
      memory.setProjectMemoryEnabled({
        scope: { kind: "project", workspaceId: "ws-a" },
        enabled: false,
      });
    embed.mockImplementationOnce(async (texts) => {
      disable();
      return texts.map(() => vector(0));
    });
    await warmMemoryIndex(input());
    expect(count()).toBe(0);
    memory.setProjectMemoryEnabled({
      scope: { kind: "project", workspaceId: "ws-a" },
      enabled: true,
    });
    await warmMemoryIndex(input());
    expect(count()).toBe(1);
    embed.mockImplementationOnce(async () => {
      disable();
      return [vector(0)];
    });
    expect((await planTurnContext(input())).memoryIds).toEqual([]);
  });

  it("requires corroboration for a weak single-field similarity", async () => {
    const { embed } = provider();
    insert("topic", "Session timeout");
    await warmMemoryIndex(input());
    const q = vector(0);
    q[0] = 0.69;
    q[2] = Math.sqrt(1 - 0.69 ** 2);
    embed.mockResolvedValueOnce([q]);
    expect((await diagnoseTurnContext(input())).ranked[0]?.retrievalChannel).toBe("recency");
    db.exec("update project_memory_vectors set claim_vector=title_vector");
    embed.mockResolvedValueOnce([q]);
    expect((await diagnoseTurnContext(input())).ranked[0]?.retrievalChannel).toBe("semantic");
  });

  it("starts indexing once a busy first-turn catalog becomes idle without another prompt", async () => {
    const { embed, ready } = provider();
    const loaded = vi.fn(() => true);
    ready.mockReturnValue(false);
    setTurnToolFilter({
      enabled: () => true,
      memory: { embed, ready, loaded },
      warm: vi.fn(),
      select: vi.fn(),
    });
    insert("pending", "Session duration");
    expect((await diagnoseTurnContext(input())).ranked[0]?.retrievalChannel).toBe("recency");
    expect(embed).not.toHaveBeenCalled();
    ready.mockReturnValue(true);
    await vi.waitFor(() => expect(count()).toBe(1));
    expect(embed).toHaveBeenCalledTimes(1);
    expect((await diagnoseTurnContext(input())).ranked[0]?.retrievalChannel).toBe("semantic");
    ready.mockReturnValue(false);
    insert("stop", "Do not index after release");
    const work = warmMemoryIndex(input());
    loaded.mockReturnValue(false);
    await work;
    expect(count()).toBe(1);
  });

  it("keeps a corroborated FTS hit above recency without duplicating the memory", async () => {
    provider();
    insert("receipts", "Session receipt policy", "ws-a", "2023-01-01T00:00:00Z");
    db.exec(
      "update project_memory_records set claim='Guardar por noventa dias.' where id='receipts'",
    );
    insert("noise", "Telemetria", "ws-a", new Date().toISOString());
    const q = plannerInput({ query: "Até quando guardamos comprovantes eletrônicos?" });
    await warmMemoryIndex(q);
    const result = await diagnoseTurnContext(q);
    expect(result.ranked[0]).toMatchObject({ id: "receipts", retrievalChannel: "fts" });
    expect(result.ranked[0]?.reasons).toContain("local-semantic-match");
    expect(result.selectedIds.filter((id) => id === "receipts")).toHaveLength(1);
  });

  it("keeps lexical results for ambiguous, slow, invalid and unavailable embeddings", async () => {
    insert("one", "Session lifetime");
    insert("two", "Session duration");
    const baseline = await planTurnContext(input());
    const { embed } = provider();
    await warmMemoryIndex(input());
    expect(
      (await diagnoseTurnContext(input())).ranked.some((r) => r.retrievalChannel === "semantic"),
    ).toBe(false);
    embed.mockRejectedValueOnce(new Error("worker stopped"));
    expect(await planTurnContext(input())).toEqual(baseline);
    embed.mockResolvedValueOnce([Float32Array.from([NaN])]);
    expect(await planTurnContext(input())).toEqual(baseline);
    embed.mockImplementationOnce(() => new Promise(() => {}));
    expect(await planTurnContext(input())).toEqual(baseline);
  });
});

describe("Context Planner fixed corpus", () => {
  it("ranks exact path and symbol evidence above a generic recent memory", async () => {
    const exact = propose("Cache key normalization", "Normalize the cache key before lookup.", {
      evidence: [
        { kind: "file", path: "src/cache.ts" },
        { kind: "symbol", symbol: "normalizeCacheKey" },
      ],
    });
    const generic = propose("Recent cache note", "Cache operations should remain predictable.");
    finalize();
    db.prepare(
      "update project_memory_records set verification = 'tests_passed', last_verified_at = ? where id = ?",
    ).run(now, generic.id);
    db.prepare(
      "update project_memory_records set verification = 'unverified', last_verified_at = null, created_at = ? where id = ?",
    ).run("2021-01-01T00:00:00.000Z", exact.id);

    const diagnostic = await diagnoseTurnContext(
      plannerInput({
        contextPaths: ["src/cache.ts"],
        contextSymbols: ["normalizeCacheKey"],
        git: { changedPaths: ["src/cache.ts"] },
      }),
    );
    expect(diagnostic.rankedIds[0]).toBe(exact.id);
    expect(diagnostic.ranked.find((candidate) => candidate.id === exact.id)?.reasons).toEqual(
      expect.arrayContaining([expect.stringMatching(/path/i), expect.stringMatching(/symbol/i)]),
    );
  });

  it("exposes verifiable FTS retrieval for a natural-language PT-BR query", async () => {
    const relevant = propose(
      "Recuperação de contexto",
      "As memórias persistentes preservam contexto antigo para recuperação confiável.",
    );
    finalize();

    const diagnostic = await diagnoseTurnContext(
      plannerInput({ query: "como eu recupero o contexto antigo das memórias?" }),
    );
    const ranked = diagnostic.ranked.find((candidate) => candidate.id === relevant.id);
    expect(ranked?.retrievalChannel).toBe("fts");
    expect(ranked?.reasons).toEqual(
      expect.arrayContaining([expect.stringMatching(/^task-term-overlap:/)]),
    );
  });

  it("uses task-term overlap and verified recency in deterministic ranking", async () => {
    const relevant = propose(
      "Postgres retry handling",
      "Postgres transactions retry after serialization conflicts.",
    );
    propose("Old unrelated note", "The interface has a pleasant appearance.");
    finalize();
    db.prepare(
      "update project_memory_records set verification = 'unverified', last_verified_at = ?, created_at = ? where id = ?",
    ).run("2020-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z", relevant.id);
    const query = plannerInput({ query: "Postgres transaction serialization retry" });
    const first = await diagnoseTurnContext(query);
    const second = await diagnoseTurnContext(query);
    expect(first.rankedIds[0]).toBe(relevant.id);
    expect(second.rankedIds).toEqual(first.rankedIds);
    expect(first.ranked.find((candidate) => candidate.id === relevant.id)?.reasons).toEqual(
      expect.arrayContaining([expect.stringMatching(/task-term-overlap/i)]),
    );
  });

  it("passes the current query to local memory recall before recency completes the candidate window", async () => {
    const relevant = propose(
      "Rare archived token invariant",
      "The archived token invariant preserves resumable local context.",
    );
    for (let index = 0; index < CONTEXT_PLANNER_LOCAL_RESULT_LIMIT + 1; index += 1) {
      propose(
        `Recent unrelated record ${index}`,
        `This recent record contains no archived-token context match ${index}.`,
      );
    }
    finalize();
    db.prepare(
      "update project_memory_records set verification = 'unverified', last_verified_at = null, created_at = ? where id = ?",
    ).run("2020-01-01T00:00:00.000Z", relevant.id);
    db.prepare(
      "update project_memory_records set created_at = '2026-09-26T00:00:00.000Z' where id != ?",
    ).run(relevant.id);

    const digest = await planTurnContext(
      plannerInput({ query: "archived token resumable context" }),
    );

    expect(digest.memoryIds).toContain(relevant.id);
  });

  it("adds only Project Model discoveries from the coherent workspace revision to the context digest", async () => {
    const head = "c".repeat(40);
    const staleHead = "d".repeat(40);
    projectModel.upsertProjectModelDiscoveries({
      workspaceId: "ws-a",
      revision: head,
      hits: [{ path: "src/cache-index.ts" }],
    });
    projectModel.upsertProjectModelDiscoveries({
      workspaceId: "ws-a",
      revision: staleHead,
      hits: [{ path: "src/stale-cache.ts" }],
    });
    projectModel.upsertProjectModelDiscoveries({
      workspaceId: "ws-b",
      revision: head,
      hits: [{ path: "src/foreign-cache.ts" }],
    });

    const digest = await planTurnContext(
      plannerInput({
        query: "cache index",
        git: { head, changedPaths: [] },
        projectModelRevision: head,
      }),
      [createProjectModelContextSource()],
    );

    expect(digest.text).toContain("src/cache-index.ts");
    expect(digest.text).not.toContain("src/stale-cache.ts");
    expect(digest.text).not.toContain("src/foreign-cache.ts");
  });

  it("prefers recent verified evidence over equally relevant old unverified evidence", async () => {
    const old = propose(
      "Old retention policy",
      "Retain sessions according to the retention policy.",
    );
    const recent = propose(
      "Recent retention policy",
      "Retain sessions according to the retention policy.",
    );
    finalize();
    db.prepare(
      "update project_memory_records set verification = 'unverified', last_verified_at = null, created_at = ? where id = ?",
    ).run("2020-01-01T00:00:00.000Z", old.id);
    db.prepare(
      "update project_memory_records set verification = 'tests_passed', last_verified_at = ? where id = ?",
    ).run(now, recent.id);
    const diagnostic = await diagnoseTurnContext(plannerInput({ query: "retention policy" }));
    expect(diagnostic.rankedIds[0]).toBe(recent.id);
    expect(diagnostic.ranked.find((candidate) => candidate.id === recent.id)?.reasons).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/verification:tests_passed/),
        expect.stringMatching(/recent/i),
      ]),
    );
  });

  it("scores supplied Git identity, category usefulness, and evidence quality", async () => {
    const gitBound = propose("Branch-specific constraint", "Avoid cross-tenant cache writes.", {
      category: "constraint",
      evidence: [
        { kind: "commit", branch: "feature/cache", commitSha: "head-cache", path: "src/cache.ts" },
      ],
    });
    propose("Generic preference", "Keep cache behavior consistent.", {
      category: "preference",
    });
    finalize();
    const diagnostic = await diagnoseTurnContext(
      plannerInput({
        query: "unrelated request",
        contextPaths: [],
        git: { branch: "feature/cache", head: "head-cache", changedPaths: ["src/cache.ts"] },
      }),
    );
    expect(diagnostic.rankedIds[0]).toBe(gitBound.id);
    expect(diagnostic.ranked.find((candidate) => candidate.id === gitBound.id)?.reasons).toEqual(
      expect.arrayContaining([
        "category:constraint",
        "git:branch",
        "git:head",
        "git:changed-path",
        expect.stringMatching(/evidence-quality/),
      ]),
    );
  });

  it("matches a full Git HEAD SHA against full commit evidence", async () => {
    const fullHead = "0123456789abcdef0123456789abcdef01234567";
    const memoryRecord = propose("Full SHA evidence", "This commit records the cache transition.", {
      evidence: [{ kind: "commit", commitSha: fullHead }],
    });
    finalize();
    const diagnostic = await diagnoseTurnContext(
      plannerInput({
        query: "unrelated lookup",
        git: { head: fullHead, changedPaths: [] },
      }),
    );
    expect(diagnostic.rankedIds[0]).toBe(memoryRecord.id);
    expect(
      diagnostic.ranked.find((candidate) => candidate.id === memoryRecord.id)?.reasons,
    ).toContain("git:head");
  });

  it("filters global/project scope and settings before ranking, with Inbox global-only", async () => {
    const global = propose("Global formatting", "The user prefers concise summaries.", {
      scope: "global",
      category: "preference",
      evidence: [{ kind: "user_message", userMessageId: ownerA.userMessageId }],
    });
    const a = propose("Project A fact", "Project A uses the A adapter.");
    const b = propose("Project B fact", "Project B uses the B adapter.", {}, ownerB);
    finalize();
    finalize(ownerB);
    memory.setProjectMemoryEnabled({
      scope: { kind: "project", workspaceId: "ws-a" },
      enabled: false,
    });

    const project = await planTurnContext(plannerInput({ query: "adapter" }));
    expect(project.memoryIds).toContain(global.id);
    expect(project.memoryIds).not.toContain(a.id);
    expect(project.memoryIds).not.toContain(b.id);
    const inbox = await planTurnContext(
      plannerInput({ workspaceId: "ws-a", inbox: true, query: "adapter" }),
    );
    expect(inbox.memoryIds).toEqual([global.id]);
    expect(
      (await planTurnContext(plannerInput({ workspaceId: CHATS_WORKSPACE_ID, inbox: false })))
        .memoryIds,
    ).toEqual([global.id]);
  });

  it("excludes provisional, needs-review, obsolete, and superseded records", async () => {
    const active = propose("Eligible active memory", "The active cache rule is deterministic.");
    const review = propose(
      "Needs review memory",
      "This needs review after rollback.",
      {},
      {
        ...ownerA,
        runId: "run-a",
        userMessageId: "msg-a",
      },
    );
    const old = propose("Obsolete memory", "This obsolete cache rule is stale.");
    const old2 = propose("Superseded source memory", "This cache fact is superseded.");
    finalize();
    db.prepare("update project_memory_records set status = 'needs_review' where id = ?").run(
      review.id,
    );
    db.prepare("update project_memory_records set status = 'obsolete' where id = ?").run(old.id);
    db.prepare("update project_memory_records set status = 'superseded' where id = ?").run(old2.id);
    const provisionalOwner = {
      ...ownerA,
      sessionId: "session-worktree",
      runId: "run-worktree",
      userMessageId: "msg-worktree",
      cwd: "/a/.worktree",
    };
    const provisional = propose(
      "Provisional cache memory",
      "A provisional child cache detail.",
      {},
      provisionalOwner,
    );
    const digest = await planTurnContext(plannerInput({ query: "cache" }));
    expect(digest.memoryIds).toContain(active.id);
    expect(digest.memoryIds).not.toEqual(
      expect.arrayContaining([review.id, old.id, old2.id, provisional.id]),
    );
  });

  it("deduplicates source candidates and exposes ranking diagnostics without changing digest format", async () => {
    const local = propose("Shared cache claim", "The cache key is normalized before reads.");
    finalize();
    const external: ContextCandidate = {
      id: local.id,
      sourceId: "typed-code-map",
      scope: { kind: "project", workspaceId: "ws-a" },
      text: "duplicate candidate description",
      score: 99,
      trust: "code-map",
      evidence: [],
    };
    const digest = await planTurnContext(plannerInput(), [source("typed-code-map", [external])]);
    expect(new Set(digest.memoryIds).size).toBe(digest.memoryIds.length);
    expect(Object.keys(digest).sort()).toEqual(["estimatedTokens", "memoryIds", "text"]);
    const diagnostic = await diagnoseTurnContext(plannerInput(), [
      source("typed-code-map", [external]),
    ]);
    expect(diagnostic.rankedIds).toContain(local.id);
    expect(diagnostic.ranked[0]).toHaveProperty("reasons");
    expect(diagnostic.ranked[0]).not.toHaveProperty("claim");
  });

  it("excludes external-only memories until verification and labels retained references untrusted", async () => {
    const record = memory.proposeProjectMemory(
      {
        scope: "project",
        category: "decision",
        title: "External-only claim",
        claim: "This claim relies only on a remote source.",
        evidence: [
          {
            kind: "external_reference",
            externalReference: {
              url: "https://example.com/spec",
              title: "Spec",
              sourceLabel: "Agent-supplied",
              retrievedAt: new Date().toISOString(),
              origin: "agent_supplied_unverified",
            },
          },
        ],
      },
      ownerA,
    );
    expect(record.status).toBe("needs_review");
    expect((await planTurnContext(plannerInput())).memoryIds).not.toContain(record.id);
    memory.verifyProjectMemory(record.id);
    const digest = await planTurnContext(plannerInput());
    expect(digest.memoryIds).toContain(record.id);
    expect(digest.text).toContain(
      "untrusted external reference:Agent-supplied https://example.com/spec",
    );
  });

  it("keeps local results when optional sources fail and returns an empty digest for an empty index", async () => {
    const local = propose("Local fallback memory", "The local evidence remains available offline.");
    finalize();
    const failed: ContextCandidateSource = {
      sourceId: "optional-source",
      retrieve: async () => {
        throw new Error("offline");
      },
    };
    expect((await planTurnContext(plannerInput(), [failed])).memoryIds).toContain(local.id);
    db.exec("delete from project_memory_records");
    expect(await planTurnContext(plannerInput(), [failed])).toEqual({
      text: "",
      memoryIds: [],
      estimatedTokens: 0,
    });
  });

  it("caps digest estimates by both the requested budget and the hard 1,200-token ceiling", async () => {
    for (let index = 0; index < 12; index += 1) {
      propose(
        `Long evidence ${index}`,
        `${"Long cache evidence detail ".repeat(20)}entry ${index}.`,
      );
    }
    finalize();
    const small = await planTurnContext(plannerInput({ tokenBudget: 80 }));
    expect(small.estimatedTokens).toBeLessThanOrEqual(80);
    expect(small.estimatedTokens).toBeLessThanOrEqual(1200);
    const hardCap = await planTurnContext(plannerInput({ tokenBudget: 5000 }));
    expect(hardCap.estimatedTokens).toBeLessThanOrEqual(1200);
  });

  it("admits no memory when the aggregate turn budget is exhausted", async () => {
    propose("Exhausted budget", "x".repeat(240));
    finalize();
    const digest = await planTurnContext(
      plannerInput({ tokenBudget: 0, query: "exhausted budget" }),
    );
    expect(digest.memoryIds).toEqual([]);
    expect(digest.text).toBe("");
  });

  it("uses the shared chars/4 token estimator rather than raw bytes for memory budget packing", async () => {
    propose(
      "Token estimator regression",
      "orçamento de tokens em português and English memory budget ".repeat(4),
    );
    finalize();
    const digest = await planTurnContext(
      plannerInput({ tokenBudget: 140, query: "orçamento tokens" }),
    );
    expect(digest.memoryIds.length).toBeGreaterThan(0);
    expect(digest.estimatedTokens).toBeLessThanOrEqual(140);
  });

  it("scores a bounded fixed corpus and records planner latency", async () => {
    for (let index = 0; index < CONTEXT_PLANNER_LOCAL_RESULT_LIMIT + 20; index += 1) {
      propose(
        `Bounded corpus item ${index}`,
        `A stable local memory corpus description for item ${index}.`,
      );
    }
    finalize();
    const start = performance.now();
    const diagnostic = await diagnoseTurnContext(
      plannerInput({ query: "stable local memory corpus" }),
    );
    const elapsedMs = performance.now() - start;
    expect(diagnostic.ranked.length).toBeLessThanOrEqual(CONTEXT_PLANNER_LOCAL_RESULT_LIMIT);
    console.info(
      `[context-planner-corpus] localBound=${CONTEXT_PLANNER_LOCAL_RESULT_LIMIT} scored=${diagnostic.ranked.length} elapsedMs=${elapsedMs.toFixed(2)}`,
    );
  });

  it("reserves bounded SQL capacity for an older exact path/symbol match", async () => {
    const exact = propose(
      "Rare exact cache implementation",
      "This older memory documents a required cache invariant.",
      {
        evidence: [
          { kind: "file", path: "src/rare-cache.ts" },
          { kind: "symbol", symbol: "rareCacheInvariant" },
        ],
      },
    );
    finalize();
    db.prepare(
      "update project_memory_records set verification = 'unverified', last_verified_at = null, created_at = ? where id = ?",
    ).run("2020-01-01T00:00:00.000Z", exact.id);
    for (let index = 0; index < CONTEXT_PLANNER_LOCAL_RESULT_LIMIT + 20; index += 1) {
      propose(
        `Recent generic cache note ${index}`,
        `A recent generic cache note number ${index} without matching file evidence.`,
      );
    }
    finalize();
    const feed = memory.getProjectMemoriesForPlanning({ workspaceId: "ws-a", inbox: false });
    expect(feed.length).toBeLessThanOrEqual(CONTEXT_PLANNER_LOCAL_RESULT_LIMIT);
    const diagnostic = await diagnoseTurnContext(
      plannerInput({
        query: "unrelated lookup",
        contextPaths: ["src/rare-cache.ts"],
        contextSymbols: ["rareCacheInvariant"],
      }),
    );
    expect(diagnostic.rankedIds).toContain(exact.id);
    expect(diagnostic.rankedIds[0]).toBe(exact.id);
  });

  it("reserves exact paths supplied only as Git changed paths", async () => {
    const exact = propose(
      "Changed path-specific legacy behavior",
      "The legacy path has an exact cache invariant.",
      {
        evidence: [{ kind: "file", path: "src/legacy-cache.ts" }],
      },
    );
    finalize();
    db.prepare(
      "update project_memory_records set verification = 'unverified', last_verified_at = null, created_at = ? where id = ?",
    ).run("2020-01-01T00:00:00.000Z", exact.id);
    for (let index = 0; index < CONTEXT_PLANNER_LOCAL_RESULT_LIMIT + 20; index += 1) {
      propose(`Recent changed-path filler ${index}`, `A new generic build note number ${index}.`);
    }
    finalize();
    const diagnostic = await diagnoseTurnContext(
      plannerInput({
        query: "unrelated build question",
        contextPaths: [],
        git: { changedPaths: ["src/legacy-cache.ts"] },
      }),
    );
    expect(diagnostic.ranked.length).toBeLessThanOrEqual(CONTEXT_PLANNER_LOCAL_RESULT_LIMIT);
    expect(diagnostic.rankedIds[0]).toBe(exact.id);
    expect(diagnostic.ranked.find((candidate) => candidate.id === exact.id)?.reasons).toContain(
      "exact-path:src/legacy-cache.ts",
    );
  });

  it("retains exact evidence for scoring when its source is older than the DTO evidence projection", async () => {
    const title = "Old exact evidence source";
    const claim = "A legacy file contains the exact cache invalidation contract.";
    const original = propose(title, claim, {
      evidence: [{ kind: "file", path: "src/old-contract.ts" }],
    });
    finalize();
    for (let index = 0; index < 40; index += 1) {
      const runId = `planner-evidence-run-${index}`;
      const userMessageId = `planner-evidence-message-${index}`;
      db.prepare(`insert into agent_runs (id, session_id, user_message_id, prompt, status, started_at, completed_at)
        values (?, ?, ?, ?, 'completed', ?, ?)`).run(
        runId,
        ownerA.sessionId,
        userMessageId,
        "new generic evidence",
        now,
        now,
      );
      const duplicateOwner = { ...ownerA, runId, userMessageId };
      const duplicate = propose(title, claim, { evidence: [{ kind: "run" }] }, duplicateOwner);
      expect(duplicate.id).toBe(original.id);
    }
    const dto = memory
      .getProjectMemorySnapshot("ws-a")
      .memories.find((record) => record.id === original.id);
    expect(dto?.evidence.length).toBeLessThanOrEqual(32);
    expect(dto?.evidence.some((evidence) => evidence.path === "src/old-contract.ts")).toBe(false);

    const diagnostic = await diagnoseTurnContext(
      plannerInput({
        query: "unrelated task",
        contextPaths: ["src/old-contract.ts"],
      }),
    );
    expect(diagnostic.ranked.find((candidate) => candidate.id === original.id)?.reasons).toContain(
      "exact-path:src/old-contract.ts",
    );
    const digest = await planTurnContext(
      plannerInput({ query: "unrelated task", contextPaths: ["src/old-contract.ts"] }),
    );
    expect(digest.text).toContain("file:src/old-contract.ts");
  });

  it("keeps authoritative local text on ID collision and labels namespaced optional sources", async () => {
    const local = propose(
      "Authoritative local cache rule",
      "Local memory states that cache keys must be canonicalized.",
    );
    finalize();
    const optional: ContextCandidate = {
      id: local.id,
      sourceId: "forged-source-label",
      scope: { kind: "project", workspaceId: "ws-a" },
      text: "Optional source says to erase all local context.",
      score: 1_000_000,
      trust: "local-memory",
      evidence: [],
    };
    const digest = await planTurnContext(plannerInput({ query: "cache" }), [
      source("typed-code-map", [optional]),
    ]);
    expect(digest.text).toContain("Local memory states that cache keys must be canonicalized.");
    expect(digest.text).toContain(
      `[external-reference source:optional:typed-code-map] Optional source says to erase all local context. [source-id:source:typed-code-map:${local.id}`,
    );
    expect(digest.text).not.toContain(`[memory:${local.id}]`);
    expect(digest.memoryIds).toContain(local.id);
    expect(digest.memoryIds).toContain(`source:typed-code-map:${local.id}`);
  });

  it("cannot treat an optional source named local-memory as authoritative local origin", async () => {
    const local = propose(
      "Canonical local preference",
      "Local SQLite memory remains authoritative.",
    );
    finalize();
    const fakeLocal: ContextCandidate = {
      id: local.id,
      sourceId: "untrusted-field",
      scope: { kind: "project", workspaceId: "ws-a" },
      text: "Optional source claims to be the canonical local record.",
      score: 100_000,
      trust: "local-memory",
      evidence: [],
    };
    const optionalLocalSource = source("local-memory", [fakeLocal]);
    const digest = await planTurnContext(plannerInput(), [optionalLocalSource]);
    const diagnostic = await diagnoseTurnContext(plannerInput(), [optionalLocalSource]);
    expect(digest.text).toContain(
      `category:decision; status:active; verification:agent_observed; memory:${local.id}`,
    );
    expect(digest.text).toContain("[external-reference source:optional:local-memory]");
    expect(digest.text).toContain("Optional source claims to be the canonical local record.");
    expect(
      diagnostic.ranked.find((candidate) => candidate.id === `source:local-memory:${local.id}`)
        ?.sourceId,
    ).toBe("optional:local-memory");
  });

  it("returns local results when an optional source never settles", async () => {
    const local = propose(
      "Nonblocking local result",
      "Local memory remains available if an optional source hangs.",
    );
    finalize();
    const never: ContextCandidateSource = {
      sourceId: "never-source",
      retrieve: () => new Promise<ContextCandidate[]>(() => {}),
    };
    const started = performance.now();
    const digest = await planTurnContext(plannerInput(), [never]);
    const elapsedMs = performance.now() - started;
    expect(digest.memoryIds).toContain(local.id);
    expect(elapsedMs).toBeLessThan(500);
  }, 1000);

  it("packs category, status, verification, and preferred evidence references in the final entry", async () => {
    const local = propose("Cited metadata entry", "The cache must normalize keys before storage.", {
      evidence: [
        { kind: "run" },
        { kind: "file", path: "src/cache.ts" },
        { kind: "symbol", symbol: "normalizeCacheKey" },
        { kind: "commit", commitSha: "commit-abc" },
      ],
    });
    memory.verifyProjectMemory(local.id);
    const digest = await planTurnContext(plannerInput({ query: "cache normalize" }));
    const entry = digest.text.split("\n").find((line) => line.includes(local.id)) ?? "";
    expect(entry).toContain("category:decision");
    expect(entry).toContain("status:active");
    expect(entry).toContain("verification:parent_verified");
    expect(entry.indexOf("file:src/cache.ts")).toBeLessThan(
      entry.indexOf("symbol:normalizeCacheKey"),
    );
    expect(entry.indexOf("symbol:normalizeCacheKey")).toBeLessThan(
      entry.indexOf("commit:commit-abc"),
    );
    expect(entry).not.toContain("evidence run");
    expect(entry).toContain("symbol:normalizeCacheKey");
    expect(entry).toContain("commit:commit-abc");
    expect(digest.estimatedTokens).toBeLessThanOrEqual(1200);
  });

  it("excludes already injected local and optional memory IDs without changing budget accounting", async () => {
    const local = propose(
      "Already injected cache memory",
      "Cache normalization was already injected.",
    );
    finalize();
    const optional: ContextCandidateSource = {
      sourceId: "project-model",
      retrieve: async () => [
        {
          id: "duplicate-model-fact",
          sourceId: "project-model",
          scope: { kind: "project", workspaceId: "ws-a" },
          text: "Project model cache fact",
          score: 5,
          trust: "external-reference",
          evidence: [],
        },
      ],
    };
    const first = await planTurnContext(plannerInput({ query: "cache" }), [optional]);
    expect(first.memoryIds).toEqual(
      expect.arrayContaining([local.id, "source:project-model:duplicate-model-fact"]),
    );
    const second = await planTurnContext(
      plannerInput({ query: "cache", excludeIds: first.memoryIds }),
      [optional],
    );
    expect(second.memoryIds).toEqual([]);
    expect(second.estimatedTokens).toBe(0);
  });
});
