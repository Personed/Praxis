// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWsTransport } from "./ws-transport";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  delete window.__MODUS_RPC__;
});

describe("createWsTransport Tauri-owned channels", () => {
  it("invokes ui-language:get without an input payload", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue({ language: "en" });

    await createWsTransport()?.invoke("ui-language:get");

    expect(invoke).toHaveBeenCalledWith("modus_ui_language_get", undefined);
  });

  it("wraps the single ui-language:set argument as the command input", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    const input = { preference: "pt-BR" };
    vi.mocked(invoke).mockResolvedValue({ language: "pt-BR" });

    await createWsTransport()?.invoke("ui-language:set", input);

    expect(invoke).toHaveBeenCalledWith("modus_ui_language_set", { input });
  });

  it("invokes appearance:get without an input payload", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue({ glass: true });

    await createWsTransport()?.invoke("appearance:get");

    expect(invoke).toHaveBeenCalledWith("modus_appearance_get", undefined);
  });

  it("wraps the single appearance:set argument as the command input", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    const input = { transparency: "off" };
    vi.mocked(invoke).mockResolvedValue({ glass: false });

    await createWsTransport()?.invoke("appearance:set", input);

    expect(invoke).toHaveBeenCalledWith("modus_appearance_set", { input });
  });

  it("invokes app version and security state without input payloads", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue("0.2.0");

    await createWsTransport()?.invoke("app:version");
    expect(invoke).toHaveBeenCalledWith("modus_app_version", undefined);

    await createWsTransport()?.invoke("app:security-state");
    expect(invoke).toHaveBeenCalledWith("modus_security_state", undefined);
  });

  it("invokes window controls without input payloads", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);

    await createWsTransport()?.invoke("window:minimize");
    expect(invoke).toHaveBeenCalledWith("modus_window_minimize", undefined);

    await createWsTransport()?.invoke("window:toggle-maximize");
    expect(invoke).toHaveBeenCalledWith("modus_window_toggle_maximize", undefined);

    await createWsTransport()?.invoke("window:state");
    expect(invoke).toHaveBeenCalledWith("modus_window_state", undefined);
  });

  it("routes app:startup-metric to its Tauri command", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    const input = { milestone: "renderer.first-commit", rendererElapsedMs: 12 };

    await createWsTransport()?.invoke("app:startup-metric", input);

    expect(invoke).toHaveBeenCalledWith("modus_app_startup_metric", { input });
  });

  it("routes rules channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("rules:list", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_rules_list", { input: "/repo" });
    await createWsTransport()?.invoke("rules:get-agents", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_rules_get_agents", { input: "/repo" });
    await createWsTransport()?.invoke("rules:save-agents", { cwd: "/repo", content: "x" });
    expect(invoke).toHaveBeenCalledWith("modus_rules_save_agents", {
      input: { cwd: "/repo", content: "x" },
    });
  });

  it("routes skills list, detail, and create channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("skills:list", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_skills_list", { input: "/repo" });
    await createWsTransport()?.invoke("skills:get", { cwd: "/repo", path: "/repo/skill/SKILL.md" });
    expect(invoke).toHaveBeenCalledWith("modus_skills_get", {
      input: { cwd: "/repo", path: "/repo/skill/SKILL.md" },
    });
    await createWsTransport()?.invoke("skills:create", {
      cwd: "/repo",
      name: "Review",
      description: "Review code",
      body: "Body",
    });
    expect(invoke).toHaveBeenCalledWith("modus_skills_create", {
      input: { cwd: "/repo", name: "Review", description: "Review code", body: "Body" },
    });
  });

  it("routes subagent settings channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("subagents:list", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_subagents_list", { input: "/repo" });
    await createWsTransport()?.invoke("subagents:get", {
      cwd: "/repo",
      path: "/repo/.modus/agents/reviewer.md",
    });
    expect(invoke).toHaveBeenCalledWith("modus_subagents_get", {
      input: { cwd: "/repo", path: "/repo/.modus/agents/reviewer.md" },
    });
    await createWsTransport()?.invoke("subagents:create", {
      cwd: "/repo",
      name: "Reviewer",
      description: "Review",
      readOnly: true,
      body: "Body",
    });
    expect(invoke).toHaveBeenCalledWith("modus_subagents_create", {
      input: {
        cwd: "/repo",
        name: "Reviewer",
        description: "Review",
        readOnly: true,
        body: "Body",
      },
    });
    await createWsTransport()?.invoke("subagents:update", {
      cwd: "/repo",
      path: "/repo/.modus/agents/reviewer.md",
      name: "Reviewer",
      description: "Review",
      readOnly: true,
      body: "Body",
    });
    expect(invoke).toHaveBeenCalledWith("modus_subagents_update", {
      input: {
        cwd: "/repo",
        path: "/repo/.modus/agents/reviewer.md",
        name: "Reviewer",
        description: "Review",
        readOnly: true,
        body: "Body",
      },
    });
    await createWsTransport()?.invoke("subagents:delete", {
      cwd: "/repo",
      path: "/repo/.modus/agents/reviewer.md",
    });
    expect(invoke).toHaveBeenCalledWith("modus_subagents_delete", {
      input: { cwd: "/repo", path: "/repo/.modus/agents/reviewer.md" },
    });
  });

  it("converts a missing Rust subagent detail back to undefined", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);

    const result = await createWsTransport()?.invoke("subagents:get", {
      cwd: "/repo",
      path: "/missing.md",
    });

    expect(result).toBeUndefined();
  });

  it.each([
    ["agent:pin", "modus_agent_sessions_pin", { id: "missing", pinned: true }],
    ["agent:rename", "modus_agent_sessions_rename", { id: "missing", title: "Title" }],
    [
      "agent:run-workspace-revision",
      "modus_git_run_workspace_revision",
      { sessionId: "session", runId: "run" },
    ],
    ["git:watch", "modus_git_watch", "/not-a-repo"],
  ] as const)("converts a null %s result back to undefined", async (channel, command, input) => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);

    const result = await createWsTransport()?.invoke(channel, input);

    expect(invoke).toHaveBeenCalledWith(command, { input });
    expect(result).toBeUndefined();
  });

  it("keeps a missing Rust automation definition as null", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);

    await expect(
      createWsTransport()?.invoke("automation:get", { id: "missing" }),
    ).resolves.toBeNull();
  });

  it("preserves the void result of Rust automation deletion", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);

    const result = await createWsTransport()?.invoke("automation:delete", { id: "automation" });

    expect(invoke).toHaveBeenCalledWith("modus_automations_delete", {
      input: { id: "automation" },
    });
    expect(result).toBeUndefined();
  });

  it("routes automation read channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("automation:list");
    expect(invoke).toHaveBeenCalledWith("modus_automations_list", undefined);
    await createWsTransport()?.invoke("automation:get", { id: "automation" });
    expect(invoke).toHaveBeenCalledWith("modus_automations_get", {
      input: { id: "automation" },
    });
    await createWsTransport()?.invoke("automation:delete", { id: "automation" });
    expect(invoke).toHaveBeenCalledWith("modus_automations_delete", {
      input: { id: "automation" },
    });
    await createWsTransport()?.invoke("automation:set-enabled", {
      id: "automation",
      enabled: true,
    });
    expect(invoke).toHaveBeenCalledWith("modus_automations_set_enabled", {
      input: { id: "automation", enabled: true },
    });
    await createWsTransport()?.invoke("automation:create", { name: "Daily" });
    expect(invoke).toHaveBeenCalledWith("modus_automations_create", { input: { name: "Daily" } });
    await createWsTransport()?.invoke("automation:update", { id: "automation", revision: 1 });
    expect(invoke).toHaveBeenCalledWith("modus_automations_update", {
      input: { id: "automation", revision: 1 },
    });
    await createWsTransport()?.invoke("automation:history", { id: "automation", limit: 20 });
    expect(invoke).toHaveBeenCalledWith("modus_automations_history", {
      input: { id: "automation", limit: 20 },
    });
  });

  it("routes workspace settings channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("workspace:list");
    expect(invoke).toHaveBeenCalledWith("modus_workspace_list", undefined);
    await createWsTransport()?.invoke("workspace:ensure-chats");
    expect(invoke).toHaveBeenCalledWith("modus_workspace_ensure_chats", undefined);
    await createWsTransport()?.invoke("workspace:pin", { id: "w", pinned: true });
    expect(invoke).toHaveBeenCalledWith("modus_workspace_pin", {
      input: { id: "w", pinned: true },
    });
    await createWsTransport()?.invoke("workspace:rename", { id: "w", displayName: "Name" });
    expect(invoke).toHaveBeenCalledWith("modus_workspace_rename", {
      input: { id: "w", displayName: "Name" },
    });
    await createWsTransport()?.invoke("workspace:reveal", { id: "w" });
    expect(invoke).toHaveBeenCalledWith("modus_workspace_reveal", { input: { id: "w" } });
  });

  it("routes browser recents channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("browser:list-recents", { workspaceId: "w" });
    expect(invoke).toHaveBeenCalledWith("modus_browser_recents_list", {
      input: { workspaceId: "w" },
    });
    await createWsTransport()?.invoke("browser:delete-recent", { id: "r" });
    expect(invoke).toHaveBeenCalledWith("modus_browser_recents_delete", { input: { id: "r" } });
  });

  it("routes docs source channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("docs:list", "workspace");
    expect(invoke).toHaveBeenCalledWith("modus_docs_sources_list", { input: "workspace" });
    await createWsTransport()?.invoke("docs:add", { workspaceId: "workspace", title: "Guide" });
    expect(invoke).toHaveBeenCalledWith("modus_docs_sources_add", {
      input: { workspaceId: "workspace", title: "Guide" },
    });
    await createWsTransport()?.invoke("docs:search", { workspaceId: "workspace", query: "guide" });
    expect(invoke).toHaveBeenCalledWith("modus_docs_sources_search", {
      input: { workspaceId: "workspace", query: "guide" },
    });
  });

  it("routes groups migration channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("app:groups-migration-notice");
    expect(invoke).toHaveBeenCalledWith("modus_groups_migration_notice", undefined);
    await createWsTransport()?.invoke("app:groups-migration-notice-dismiss");
    expect(invoke).toHaveBeenCalledWith("modus_groups_migration_dismiss", undefined);
    await createWsTransport()?.invoke("agent:migrated-group-transcript", "session");
    expect(invoke).toHaveBeenCalledWith("modus_groups_migration_transcript", { input: "session" });
    await createWsTransport()?.invoke("checkpoint:list", "session");
    expect(invoke).toHaveBeenCalledWith("modus_checkpoints_list", { input: "session" });
    await createWsTransport()?.invoke("checkpoint:restore", { checkpointId: "checkpoint" });
    expect(invoke).toHaveBeenCalledWith("modus_checkpoints_restore", {
      input: { checkpointId: "checkpoint" },
    });
    await createWsTransport()?.invoke("review:list", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_reviews_list", { input: "/repo" });
    await createWsTransport()?.invoke("agents:list");
    expect(invoke).toHaveBeenCalledWith("modus_agents_list", undefined);
    await createWsTransport()?.invoke("agents:archive", { id: "agent", archived: true });
    expect(invoke).toHaveBeenCalledWith("modus_agents_archive", {
      input: { id: "agent", archived: true },
    });
    await createWsTransport()?.invoke("workspace:archive-chats", { id: "workspace" });
    expect(invoke).toHaveBeenCalledWith("modus_agent_sessions_archive_workspace_chats", {
      input: { id: "workspace" },
    });
    await createWsTransport()?.invoke("workspace:open");
    expect(invoke).toHaveBeenCalledWith("modus_workspace_open", undefined);
    await createWsTransport()?.invoke("model:custom-provider-config", "custom");
    expect(invoke).toHaveBeenCalledWith("modus_model_custom_provider_config", {
      input: "custom",
    });
    await createWsTransport()?.invoke("context:search", {
      workspaceId: "workspace",
      cwd: "/repo",
      query: "app",
    });
    expect(invoke).toHaveBeenCalledWith("modus_context_search", {
      input: { workspaceId: "workspace", cwd: "/repo", query: "app" },
    });
    await createWsTransport()?.invoke("agent:archive", "session");
    expect(invoke).toHaveBeenCalledWith("modus_agent_sessions_archive", {
      input: "session",
    });
    await createWsTransport()?.invoke("agent:restore", "session");
    expect(invoke).toHaveBeenCalledWith("modus_agent_sessions_restore", {
      input: "session",
    });
    await createWsTransport()?.invoke("agent:branch-state", "session");
    expect(invoke).toHaveBeenCalledWith("modus_agent_branch_state", { input: "session" });
    await createWsTransport()?.invoke("agents:open-chat", { id: "agent" });
    expect(invoke).toHaveBeenCalledWith("modus_agents_open_chat", {
      input: { id: "agent" },
    });
    await createWsTransport()?.invoke("agent:list-runs", "session");
    expect(invoke).toHaveBeenCalledWith("modus_agent_runs_list", { input: "session" });
    const pageRequest = { sessionId: "session", options: { direction: "backward", limit: 32 } };
    await createWsTransport()?.invoke("agent:list-event-page", pageRequest);
    expect(invoke).toHaveBeenCalledWith("modus_agent_event_page_list", { input: pageRequest });
    await createWsTransport()?.invoke("agent:list", { includeSessionId: "session" });
    expect(invoke).toHaveBeenCalledWith("modus_agent_sessions_list", {
      input: { includeSessionId: "session" },
    });
    for (const [channel, command] of [
      ["agent:apply-subagent-worktree", "modus_subagent_worktrees_apply"],
      ["agent:abort-subagent-worktree-apply", "modus_subagent_worktrees_abort_apply"],
      ["agent:cleanup-subagent-worktree", "modus_subagent_worktrees_cleanup"],
    ] as const) {
      await createWsTransport()?.invoke(channel, "child");
      expect(invoke).toHaveBeenCalledWith(command, { input: "child" });
    }
    await createWsTransport()?.invoke("agent:list-archived", "workspace");
    expect(invoke).toHaveBeenCalledWith("modus_agent_sessions_list_archived", {
      input: "workspace",
    });
    await createWsTransport()?.invoke("agent:pin", { id: "session", pinned: true });
    expect(invoke).toHaveBeenCalledWith("modus_agent_sessions_pin", {
      input: { id: "session", pinned: true },
    });
    await createWsTransport()?.invoke("agent:rename", { id: "session", title: "title" });
    expect(invoke).toHaveBeenCalledWith("modus_agent_sessions_rename", {
      input: { id: "session", title: "title" },
    });
  });

  it("routes adaptive harness channels to window-scoped Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    const { invoke } = await import("@tauri-apps/api/core");
    const channels = {
      "harness-insights:get": "modus_harness_insights_get",
      "harness-promotions:list": "modus_harness_promotions_list",
      "harness-promotions:promote": "modus_harness_promotions_promote",
      "harness-promotions:reject": "modus_harness_promotions_reject",
      "harness-failure-blacklist:list": "modus_harness_failure_blacklist_list",
      "harness-failure-blacklist:clear": "modus_harness_failure_blacklist_clear",
    };
    for (const [channel, command] of Object.entries(channels)) {
      await createWsTransport()?.invoke(channel, { workspaceId: "w" });
      expect(invoke).toHaveBeenCalledWith(command, { input: { workspaceId: "w" } });
    }
  });

  it("routes permission settings channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("permission:get-mode", {});
    expect(invoke).toHaveBeenCalledWith("modus_permission_get_mode", { input: {} });
    await createWsTransport()?.invoke("permission:set-mode", { mode: "auto", cwd: "/repo" });
    expect(invoke).toHaveBeenCalledWith("modus_permission_set_mode", {
      input: { mode: "auto", cwd: "/repo" },
    });
    await createWsTransport()?.invoke("permission:clear-project-mode", { cwd: "/repo" });
    expect(invoke).toHaveBeenCalledWith("modus_permission_clear_project_mode", {
      input: { cwd: "/repo" },
    });
    await createWsTransport()?.invoke("permission:get-ask-missing-target");
    expect(invoke).toHaveBeenCalledWith("modus_permission_get_ask_missing_target", undefined);
    await createWsTransport()?.invoke("permission:set-ask-missing-target", { enabled: false });
    expect(invoke).toHaveBeenCalledWith("modus_permission_set_ask_missing_target", {
      input: { enabled: false },
    });
    await createWsTransport()?.invoke("permission:list");
    expect(invoke).toHaveBeenCalledWith("modus_permission_list_decisions", undefined);
  });

  it("routes read-only git channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("git:is-repository", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_git_is_repository", { input: "/repo" });
    await createWsTransport()?.invoke("git:log", { cwd: "/repo", limit: 25 });
    expect(invoke).toHaveBeenCalledWith("modus_git_log", {
      input: { cwd: "/repo", limit: 25 },
    });
    await createWsTransport()?.invoke("git:init", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_git_init", { input: "/repo" });
    await createWsTransport()?.invoke("git:branches", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_git_branches", { input: "/repo" });
    await createWsTransport()?.invoke("git:checkout", {
      cwd: "/repo",
      name: "feature",
      remote: true,
    });
    expect(invoke).toHaveBeenCalledWith("modus_git_checkout", {
      input: { cwd: "/repo", name: "feature", remote: true },
    });
    await createWsTransport()?.invoke("diff:status", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_git_diff_status", { input: "/repo" });
    await createWsTransport()?.invoke("diff:stage", { cwd: "/repo", path: "a.ts" });
    expect(invoke).toHaveBeenCalledWith("modus_git_diff_stage", {
      input: { cwd: "/repo", path: "a.ts" },
    });
    await createWsTransport()?.invoke("diff:unstage", { cwd: "/repo", path: "a.ts" });
    expect(invoke).toHaveBeenCalledWith("modus_git_diff_unstage", {
      input: { cwd: "/repo", path: "a.ts" },
    });
    await createWsTransport()?.invoke("diff:discard-unstaged", { cwd: "/repo", path: "a.ts" });
    expect(invoke).toHaveBeenCalledWith("modus_git_diff_discard_unstaged", {
      input: { cwd: "/repo", path: "a.ts" },
    });
    await createWsTransport()?.invoke("diff:commit-or-push", {
      cwd: "/repo",
      message: "commit",
      commit: true,
      push: true,
      includeUnstaged: true,
    });
    expect(invoke).toHaveBeenCalledWith("modus_git_diff_commit_or_push", {
      input: {
        cwd: "/repo",
        message: "commit",
        commit: true,
        push: true,
        includeUnstaged: true,
      },
    });
    await createWsTransport()?.invoke("diff:read", { cwd: "/repo", path: "a.ts", mode: "staged" });
    expect(invoke).toHaveBeenCalledWith("modus_git_diff_read", {
      input: { cwd: "/repo", path: "a.ts", mode: "staged" },
    });
    await createWsTransport()?.invoke("diff:review", {
      cwd: "/repo",
      target: { type: "unstaged" },
    });
    expect(invoke).toHaveBeenCalledWith("modus_git_diff_review", {
      input: { cwd: "/repo", target: { type: "unstaged" } },
    });
    await createWsTransport()?.invoke("diff:file-patch", {
      cwd: "/repo",
      path: "file.txt",
      target: { type: "unstaged" },
      untracked: false,
      ignoreWhitespace: false,
    });
    expect(invoke).toHaveBeenCalledWith("modus_git_diff_file_patch", {
      input: {
        cwd: "/repo",
        path: "file.txt",
        target: { type: "unstaged" },
        untracked: false,
        ignoreWhitespace: false,
      },
    });
    await createWsTransport()?.invoke("diff:stats", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_git_diff_stats", { input: "/repo" });
    await createWsTransport()?.invoke("diff:stats-since", { cwd: "/repo", base: "HEAD" });
    expect(invoke).toHaveBeenCalledWith("modus_git_diff_stats", {
      input: { cwd: "/repo", base: "HEAD" },
    });
    await createWsTransport()?.invoke("diff:session-stats", "session");
    expect(invoke).toHaveBeenCalledWith("modus_git_diff_session_stats", { input: "session" });
    await createWsTransport()?.invoke("agent:run-workspace-revision", {
      sessionId: "session",
      runId: "run",
    });
    expect(invoke).toHaveBeenCalledWith("modus_git_run_workspace_revision", {
      input: { sessionId: "session", runId: "run" },
    });
  });

  it("routes git watcher channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("git:watch", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_git_watch", { input: "/repo" });
    await createWsTransport()?.invoke("git:unwatch", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_git_unwatch", { input: "/repo" });
  });

  it("routes preview reads to Tauri and decodes binary responses", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue({ bytes: { __modus_bytes: "AQL/" } });
    const result = await createWsTransport()?.invoke("preview:read", {
      cwd: "/repo",
      path: "a.png",
    });
    expect(invoke).toHaveBeenCalledWith("modus_preview_read", {
      input: { cwd: "/repo", path: "a.png" },
    });
    expect((result as { bytes: Uint8Array }).bytes).toBeInstanceOf(Uint8Array);
    expect([...(result as { bytes: Uint8Array }).bytes]).toEqual([1, 2, 255]);
  });

  it("routes file list and read channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("files:list", { cwd: "/repo" });
    expect(invoke).toHaveBeenCalledWith("modus_files_list", { input: { cwd: "/repo" } });
    await createWsTransport()?.invoke("files:read", { cwd: "/repo", path: "a.ts" });
    expect(invoke).toHaveBeenCalledWith("modus_files_read", {
      input: { cwd: "/repo", path: "a.ts" },
    });
    await createWsTransport()?.invoke("files:write", { cwd: "/repo", path: "a.ts", content: "x" });
    expect(invoke).toHaveBeenCalledWith("modus_files_write", {
      input: { cwd: "/repo", path: "a.ts", content: "x" },
    });
    await createWsTransport()?.invoke("files:watch", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_files_watch", { input: "/repo" });
    await createWsTransport()?.invoke("files:watch-status", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_files_watch_status", { input: "/repo" });
    await createWsTransport()?.invoke("files:unwatch", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_files_unwatch", { input: "/repo" });
  });

  it("routes mcp:entry to Tauri and preserves undefined for missing entries", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);

    const result = await createWsTransport()?.invoke("mcp:entry", {
      cwd: "/repo",
      name: "filesystem",
    });

    expect(invoke).toHaveBeenCalledWith("modus_mcp_entry", {
      input: { cwd: "/repo", name: "filesystem" },
    });
    expect(result).toBeUndefined();
  });

  it("routes config opener channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("mcp:open-config", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_mcp_open_config", { input: "/repo" });
    await createWsTransport()?.invoke("skills:open-dir", "/repo");
    expect(invoke).toHaveBeenCalledWith("modus_skills_open_dir", { input: "/repo" });
    await createWsTransport()?.invoke("subagents:open-dir", { cwd: "/repo", scope: "user" });
    expect(invoke).toHaveBeenCalledWith("modus_subagents_open_dir", {
      input: { cwd: "/repo", scope: "user" },
    });
  });

  it("routes personalization channels to Tauri commands", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    await createWsTransport()?.invoke("personalization:get");
    expect(invoke).toHaveBeenCalledWith("modus_personalization_get", undefined);
    await createWsTransport()?.invoke("personalization:save", { content: "x" });
    expect(invoke).toHaveBeenCalledWith("modus_personalization_save", { input: { content: "x" } });
    await createWsTransport()?.invoke("personalization:open");
    expect(invoke).toHaveBeenCalledWith("modus_personalization_open", undefined);
  });

  it("routes file:open to its Tauri command", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);

    await createWsTransport()?.invoke("file:open", { cwd: "/repo/project", path: "src/a.ts" });

    expect(invoke).toHaveBeenCalledWith("modus_file_open", {
      input: { cwd: "/repo/project", path: "src/a.ts" },
    });
  });

  it("routes image tools and encodes Uint8Array payloads compactly", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);
    const png = new Uint8Array([1, 2, 255]);

    await createWsTransport()?.invoke("clipboard:write-image", { png });

    expect(invoke).toHaveBeenCalledWith("modus_clipboard_write_image", {
      input: { png: { __modus_bytes: "AQL/" } },
    });

    await createWsTransport()?.invoke("dialog:save-image", { png, defaultName: "chart" });
    expect(invoke).toHaveBeenCalledWith("modus_dialog_save_image", {
      input: { png: { __modus_bytes: "AQL/" }, defaultName: "chart" },
    });
  });

  it("invokes update:take-restored-ui-state without an input payload", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);

    await createWsTransport()?.invoke("update:take-restored-ui-state");

    expect(invoke).toHaveBeenCalledWith("modus_update_take_restored_ui_state", undefined);
  });

  it("wraps the single update:save-ui-state argument as the command input", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    const input = { activeWorkspaceId: "ws-1", settingsOpen: false };
    vi.mocked(invoke).mockResolvedValue(null);

    await createWsTransport()?.invoke("update:save-ui-state", input);

    expect(invoke).toHaveBeenCalledWith("modus_update_save_ui_state", { input });
  });
});

describe("createWsTransport terminal routes", () => {
  it.each([
    ["terminal:create", "modus_terminal_create", { workspaceId: "ws-1" }],
    ["terminal:write", "modus_terminal_write", { terminalId: "t", data: "x" }],
    ["terminal:resize", "modus_terminal_resize", { terminalId: "t", cols: 80, rows: 24 }],
    ["terminal:kill", "modus_terminal_kill", "t"],
    ["terminal:remove", "modus_terminal_remove", "t"],
  ] as const)("routes %s through the Rust terminal plugin boundary", async (channel, command, input) => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);

    await createWsTransport()?.invoke(channel, input);

    expect(invoke).toHaveBeenLastCalledWith(command, { input });
  });

  it("serializes terminal commands so rapid writes keep renderer order", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    let resolveFirst: ((value: null) => void) | undefined;
    vi.mocked(invoke)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValue(null);
    const transport = createWsTransport();

    const first = transport?.invoke("terminal:write", { terminalId: "t", data: "a" });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    const second = transport?.invoke("terminal:write", { terminalId: "t", data: "b" });
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(1);

    resolveFirst?.(null);
    await first;
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    await second;
    expect(vi.mocked(invoke).mock.calls.map((call) => call[1])).toEqual([
      { input: { terminalId: "t", data: "a" } },
      { input: { terminalId: "t", data: "b" } },
    ]);
  });

  it("invokes terminal:list without an input payload", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue([]);

    await expect(createWsTransport()?.invoke("terminal:list")).resolves.toEqual([]);

    expect(invoke).toHaveBeenCalledWith("modus_terminal_list", undefined);
  });

  it.each([
    ["terminal:write", { terminalId: "t", data: "x" }],
    ["terminal:resize", { terminalId: "t", cols: 80, rows: 24 }],
    ["terminal:kill", "t"],
    ["terminal:remove", "t"],
  ] as const)("maps the void result of %s back to undefined", async (channel, input) => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue(null);

    await expect(createWsTransport()?.invoke(channel, input)).resolves.toBeUndefined();
  });
});

describe("createWsTransport project-memory routes", () => {
  it("routes project-memory channels to Tauri commands with the single input", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.mocked(invoke).mockResolvedValue({
      globalEnabled: true,
      projectEnabled: true,
      memories: [],
    });
    const transport = createWsTransport();
    for (const [channel, command, input] of [
      ["project-memory:snapshot", "modus_project_memory_snapshot", { workspaceId: "ws-1" }],
      [
        "project-memory:set-enabled",
        "modus_project_memory_set_enabled",
        { scope: { kind: "global" }, enabled: false },
      ],
      ["project-memory:verify", "modus_project_memory_verify", { memoryId: "m" }],
      ["project-memory:mark-obsolete", "modus_project_memory_mark_obsolete", { memoryId: "m" }],
      ["project-memory:delete", "modus_project_memory_delete", { memoryId: "m" }],
    ] as const) {
      await transport?.invoke(channel, input);
      expect(invoke).toHaveBeenLastCalledWith(command, { input });
    }
  });
});

describe("createWsTransport workspace:select shadow", () => {
  class FakeSocket {
    static sent: { type: string; id: number; channel: string; args: unknown[] }[] = [];
    static order: string[] = [];
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((evt: { data: string }) => void) | null = null;
    constructor() {
      queueMicrotask(() => this.onopen?.());
    }
    send(data: string) {
      const message = JSON.parse(data);
      FakeSocket.sent.push(message);
      FakeSocket.order.push(`sidecar:${message.channel}`);
      queueMicrotask(() =>
        this.onmessage?.({ data: JSON.stringify({ type: "result", id: message.id }) }),
      );
    }
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    FakeSocket.sent = [];
    FakeSocket.order = [];
  });

  it("selects in Rust first, then forwards the same payload to the sidecar handler", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.mocked(invoke).mockImplementation(async (command) => {
      FakeSocket.order.push(`rust:${command}`);
      return null;
    });
    const input = { workspaceId: "ws-1" };

    await expect(createWsTransport()?.invoke("workspace:select", input)).resolves.toBeUndefined();

    expect(invoke).toHaveBeenCalledWith("modus_workspace_select", { input });
    expect(FakeSocket.order).toEqual(["rust:modus_workspace_select", "sidecar:workspace:select"]);
    expect(FakeSocket.sent).toEqual([
      { type: "invoke", id: 1, channel: "workspace:select", args: [input] },
    ]);
  });

  it("does not forward to the sidecar when the Rust select rejects", async () => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.mocked(invoke).mockRejectedValue("Workspace not found.");

    await expect(
      createWsTransport()?.invoke("workspace:select", { workspaceId: "missing" }),
    ).rejects.toBe("Workspace not found.");
    expect(FakeSocket.sent).toEqual([]);
  });
});

describe("createWsTransport MCP config writes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["mcp:delete", "modus_mcp_delete", { cwd: "/repo", name: "server" }],
    ["mcp:set-enabled", "modus_mcp_set_enabled", { cwd: "/repo", name: "server", enabled: false }],
    [
      "mcp:upsert",
      "modus_mcp_upsert",
      { cwd: "/repo", name: "server", transport: "stdio", command: "run", enabled: true },
    ],
    ["mcp:sync", "modus_mcp_sync", "/repo"],
    [
      "mcp:approve",
      "modus_mcp_approve",
      { cwd: "/repo", name: "server", expectedFingerprint: "a".repeat(64) },
    ],
  ])("routes %s to Rust, which reconciles through the sidecar itself", async (channel, command, input) => {
    window.__MODUS_RPC__ = { port: 1, token: "token" };
    const sockets: unknown[] = [];
    vi.stubGlobal(
      "WebSocket",
      class {
        constructor() {
          sockets.push(this);
        }
        send() {
          throw new Error("sidecar must not be invoked");
        }
      },
    );
    vi.mocked(invoke).mockResolvedValue([{ name: "server" }]);

    await expect(createWsTransport()?.invoke(channel, input)).resolves.toEqual([
      { name: "server" },
    ]);
    expect(invoke).toHaveBeenCalledWith(command, { input });
  });
});
