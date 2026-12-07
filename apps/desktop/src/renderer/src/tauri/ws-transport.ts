/**
 * WebSocket transport to the Node sidecar (Electron replacement).
 * Connects when the Tauri shell injects window.__MODUS_RPC__ = {port, token}.
 */
import type { ModusListener, ModusTransport } from "../../../preload/transport";

declare global {
  interface Window {
    __MODUS_RPC__?: { port: number; token: string };
    __MODUS_ENV__?: { platform: string; systemVersion: string; argv: string[] };
    __MODUS_SECURITY_RUNTIME_PROBE__?: unknown;
  }
}

const MODUS_BYTES_KEY = "__modus_bytes";

function encodeBytesBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function decodeBytesBase64(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function decodeBinaryPayload(value: unknown, depth = 0): unknown {
  if (depth > 16) return value;
  if (Array.isArray(value)) return value.map((item) => decodeBinaryPayload(item, depth + 1));
  if (value && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    const entries = Object.entries(value as Record<string, unknown>);
    if (
      entries.length === 1 &&
      typeof entries[0]?.[1] === "string" &&
      entries[0][0] === MODUS_BYTES_KEY
    ) {
      return decodeBytesBase64(entries[0][1]);
    }
    return Object.fromEntries(
      entries.map(([key, item]) => [key, decodeBinaryPayload(item, depth + 1)]),
    );
  }
  return value;
}

/** Tauri serializes byte arrays as JSON number arrays; use a compact internal sentinel instead. */
function encodeBinaryPayload(value: unknown, depth = 0): unknown {
  if (depth > 16) return value;
  if (value instanceof Uint8Array) return { [MODUS_BYTES_KEY]: encodeBytesBase64(value) };
  if (value instanceof ArrayBuffer) {
    return { [MODUS_BYTES_KEY]: encodeBytesBase64(new Uint8Array(value)) };
  }
  if (Array.isArray(value)) return value.map((item) => encodeBinaryPayload(item, depth + 1));
  if (value && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, encodeBinaryPayload(item, depth + 1)]),
    );
  }
  return value;
}

export function createWsTransport(): ModusTransport | null {
  const rpc = window.__MODUS_RPC__;
  if (!rpc) return null;

  const listeners = new Map<string, Set<ModusListener>>();
  const latestBrowserFrames = new Map<string, unknown>();
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let nextId = 0;
  let socket: WebSocket | null = null;
  let ready: Promise<void> | null = null;

  function connect(port: number, token: string): Promise<void> {
    if (ready) return ready;
    ready = new Promise((resolve, reject) => {
      socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`);
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error("sidecar websocket error"));
      socket.onclose = () => {
        for (const p of pending.values()) p.reject(new Error("sidecar disconnected"));
        pending.clear();
        ready = null;
        socket = null;
        // Reconnect after a short delay; services broadcast to all clients anyway.
        setTimeout(() => void connect(port, token).catch(() => undefined), 500);
      };
      socket.onmessage = (evt) => {
        let msg: {
          type?: string;
          id?: number;
          value?: unknown;
          error?: string;
          channel?: string;
          args?: unknown[];
        };
        try {
          msg = JSON.parse(String(evt.data));
        } catch {
          return;
        }
        if (msg.type === "result" || msg.type === "error") {
          const p = pending.get(msg.id ?? -1);
          if (!p) return;
          pending.delete(msg.id ?? -1);
          if (msg.type === "error") p.reject(new Error(msg.error ?? "ipc error"));
          else p.resolve(msg.value);
        } else if (msg.type === "event" && msg.channel) {
          const payload = msg.args && msg.args.length === 1 ? msg.args[0] : msg.args;
          if (msg.channel === "browser:frame") {
            const tabId =
              payload && typeof payload === "object"
                ? (payload as { tabId?: unknown }).tabId
                : undefined;
            if (typeof tabId === "string" && tabId) {
              latestBrowserFrames.set(tabId, payload);
              if (latestBrowserFrames.size > 8) {
                const oldest = latestBrowserFrames.keys().next().value;
                if (oldest) latestBrowserFrames.delete(oldest);
              }
            }
          }
          for (const listener of listeners.get(msg.channel) ?? []) {
            listener({}, payload);
          }
        }
      };
    });
    return ready;
  }

  const env = window.__MODUS_ENV__ ?? {
    platform: "linux",
    systemVersion: "",
    argv: [],
  };

  // Channels the Tauri shell owns (updater engine, UI restore snapshots, window
  // controls, and shell services). Everything else goes to the sidecar over the WebSocket.
  const tauriCommands: Record<string, string> = {
    "app:version": "modus_app_version",
    "app:security-state": "modus_security_state",
    "window:minimize": "modus_window_minimize",
    "window:toggle-maximize": "modus_window_toggle_maximize",
    "window:state": "modus_window_state",
    "window:close": "modus_window_close",
    "app:startup-metric": "modus_app_startup_metric",
    "rules:list": "modus_rules_list",
    "rules:get-agents": "modus_rules_get_agents",
    "rules:save-agents": "modus_rules_save_agents",
    "skills:list": "modus_skills_list",
    "skills:get": "modus_skills_get",
    "skills:create": "modus_skills_create",
    "subagents:list": "modus_subagents_list",
    "subagents:get": "modus_subagents_get",
    "subagents:create": "modus_subagents_create",
    "subagents:update": "modus_subagents_update",
    "subagents:delete": "modus_subagents_delete",
    "permission:get-mode": "modus_permission_get_mode",
    "permission:set-mode": "modus_permission_set_mode",
    "permission:clear-project-mode": "modus_permission_clear_project_mode",
    "permission:get-ask-missing-target": "modus_permission_get_ask_missing_target",
    "permission:set-ask-missing-target": "modus_permission_set_ask_missing_target",
    "permission:get-adaptive-auto-spawn": "modus_permission_get_adaptive_auto_spawn",
    "permission:set-adaptive-auto-spawn": "modus_permission_set_adaptive_auto_spawn",
    "permission:list": "modus_permission_list_decisions",
    "browser:list-recents": "modus_browser_recents_list",
    "browser:delete-recent": "modus_browser_recents_delete",
    "docs:list": "modus_docs_sources_list",
    "docs:add": "modus_docs_sources_add",
    "docs:search": "modus_docs_sources_search",
    "context:search": "modus_context_search",
    "automation:list": "modus_automations_list",
    "automation:get": "modus_automations_get",
    "automation:history": "modus_automations_history",
    "automation:delete": "modus_automations_delete",
    "automation:set-enabled": "modus_automations_set_enabled",
    "automation:create": "modus_automations_create",
    "automation:update": "modus_automations_update",
    "automation:next-occurrence": "modus_automations_next_occurrence",
    "app:groups-migration-notice": "modus_groups_migration_notice",
    "app:groups-migration-notice-dismiss": "modus_groups_migration_dismiss",
    "agent:migrated-group-transcript": "modus_groups_migration_transcript",
    "checkpoint:list": "modus_checkpoints_list",
    "checkpoint:restore": "modus_checkpoints_restore",
    "review:list": "modus_reviews_list",
    "agents:list": "modus_agents_list",
    "agents:archive": "modus_agents_archive",
    "agents:open-chat": "modus_agents_open_chat",
    "agent:list-runs": "modus_agent_runs_list",
    "agent:list-event-page": "modus_agent_event_page_list",
    "agent:list": "modus_agent_sessions_list",
    "agent:apply-subagent-worktree": "modus_subagent_worktrees_apply",
    "agent:abort-subagent-worktree-apply": "modus_subagent_worktrees_abort_apply",
    "agent:cleanup-subagent-worktree": "modus_subagent_worktrees_cleanup",
    "agent:list-archived": "modus_agent_sessions_list_archived",
    "agent:pin": "modus_agent_sessions_pin",
    "agent:rename": "modus_agent_sessions_rename",
    "agent:restore": "modus_agent_sessions_restore",
    "agent:branch-state": "modus_agent_branch_state",
    "agent:archive": "modus_agent_sessions_archive",
    "workspace:archive-chats": "modus_agent_sessions_archive_workspace_chats",
    "terminal:create": "modus_terminal_create",
    "terminal:write": "modus_terminal_write",
    "terminal:resize": "modus_terminal_resize",
    "terminal:kill": "modus_terminal_kill",
    "terminal:remove": "modus_terminal_remove",
    "terminal:list": "modus_terminal_list",
    "model:custom-provider-config": "modus_model_custom_provider_config",
    "model:provider-connection-methods": "modus_model_provider_connection_methods",
    "workspace:open": "modus_workspace_open",
    "workspace:list": "modus_workspace_list",
    "workspace:ensure-chats": "modus_workspace_ensure_chats",
    "workspace:pin": "modus_workspace_pin",
    "workspace:rename": "modus_workspace_rename",
    "workspace:reveal": "modus_workspace_reveal",
    "workspace:select": "modus_workspace_select",
    "harness-insights:get": "modus_harness_insights_get",
    "harness-promotions:list": "modus_harness_promotions_list",
    "harness-promotions:promote": "modus_harness_promotions_promote",
    "harness-promotions:reject": "modus_harness_promotions_reject",
    "harness-failure-blacklist:list": "modus_harness_failure_blacklist_list",
    "harness-failure-blacklist:clear": "modus_harness_failure_blacklist_clear",
    "project-memory:snapshot": "modus_project_memory_snapshot",
    "project-memory:set-enabled": "modus_project_memory_set_enabled",
    "project-memory:verify": "modus_project_memory_verify",
    "project-memory:mark-obsolete": "modus_project_memory_mark_obsolete",
    "project-memory:delete": "modus_project_memory_delete",
    "git:is-repository": "modus_git_is_repository",
    "git:watch": "modus_git_watch",
    "git:unwatch": "modus_git_unwatch",
    "git:init": "modus_git_init",
    "git:log": "modus_git_log",
    "git:branches": "modus_git_branches",
    "git:checkout": "modus_git_checkout",
    "diff:read": "modus_git_diff_read",
    "diff:status": "modus_git_diff_status",
    "diff:stage": "modus_git_diff_stage",
    "diff:unstage": "modus_git_diff_unstage",
    "diff:discard-unstaged": "modus_git_diff_discard_unstaged",
    "diff:commit-or-push": "modus_git_diff_commit_or_push",
    "diff:file-patch": "modus_git_diff_file_patch",
    "diff:review": "modus_git_diff_review",
    "diff:stats": "modus_git_diff_stats",
    "diff:stats-since": "modus_git_diff_stats",
    "diff:session-stats": "modus_git_diff_session_stats",
    "agent:run-workspace-revision": "modus_git_run_workspace_revision",
    "preview:read": "modus_preview_read",
    "files:list": "modus_files_list",
    "files:read": "modus_files_read",
    "files:write": "modus_files_write",
    "files:watch": "modus_files_watch",
    "files:watch-status": "modus_files_watch_status",
    "files:unwatch": "modus_files_unwatch",
    "mcp:entry": "modus_mcp_entry",
    "mcp:delete": "modus_mcp_delete",
    "mcp:set-enabled": "modus_mcp_set_enabled",
    "mcp:upsert": "modus_mcp_upsert",
    "mcp:open-config": "modus_mcp_open_config",
    "mcp:sync": "modus_mcp_sync",
    "mcp:approve": "modus_mcp_approve",
    "skills:open-dir": "modus_skills_open_dir",
    "subagents:open-dir": "modus_subagents_open_dir",
    "personalization:get": "modus_personalization_get",
    "personalization:save": "modus_personalization_save",
    "personalization:open": "modus_personalization_open",
    "file:open": "modus_file_open",
    "clipboard:write-image": "modus_clipboard_write_image",
    "dialog:save-image": "modus_dialog_save_image",
    "update:get-state": "modus_update_get_state",
    "update:install": "modus_update_install",
    "update:retry": "modus_update_check",
    "update:restart-now": "modus_update_restart",
    "update:open-release-page": "modus_update_open_release",
    "update:dismiss": "modus_update_dismiss",
    "update:save-ui-state": "modus_update_save_ui_state",
    "update:take-restored-ui-state": "modus_update_take_restored_ui_state",
    "ui-language:get": "modus_ui_language_get",
    "ui-language:set": "modus_ui_language_set",
    "appearance:get": "modus_appearance_get",
    "appearance:set": "modus_appearance_set",
  };
  const tauriEvents = new Set([
    "update:state-event",
    "ui-language:event",
    "appearance:event",
    "window:state-event",
    "files:event",
    "git:event",
    "agent:event",
    "terminal:event",
  ]);
  const tauriEventsHooked = new Set<string>();

  const orderedTerminalCommands = new Set([
    "modus_terminal_create",
    "modus_terminal_write",
    "modus_terminal_resize",
    "modus_terminal_kill",
    "modus_terminal_remove",
    "modus_terminal_list",
  ]);
  let terminalCommandQueue = Promise.resolve();

  async function tauriInvoke<T>(command: string, args: unknown[]): Promise<T> {
    const { invoke } = await import("@tauri-apps/api/core");
    const encodedArgs = args.map((arg) => encodeBinaryPayload(arg));
    const payload =
      encodedArgs.length === 0
        ? undefined
        : { input: encodedArgs.length === 1 ? encodedArgs[0] : encodedArgs };
    const result = decodeBinaryPayload(await invoke(command, payload)) as T;
    return (
      (command === "modus_skills_get" ||
        command === "modus_subagents_get" ||
        command === "modus_mcp_entry" ||
        command === "modus_workspace_open" ||
        command === "modus_model_custom_provider_config" ||
        command === "modus_automations_delete" ||
        command === "modus_agent_sessions_pin" ||
        command === "modus_agent_sessions_rename" ||
        command === "modus_terminal_write" ||
        command === "modus_terminal_resize" ||
        command === "modus_terminal_kill" ||
        command === "modus_terminal_remove" ||
        command === "modus_git_run_workspace_revision" ||
        command === "modus_git_watch") &&
      result === null
        ? undefined
        : result
    ) as T;
  }

  function orderedTerminalInvoke<T>(command: string, args: unknown[]): Promise<T> {
    const result = terminalCommandQueue.then(() => tauriInvoke<T>(command, args));
    terminalCommandQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  const { port, token } = rpc;
  if (window.__MODUS_SECURITY_RUNTIME_PROBE__) {
    void connect(port, token).catch(() => undefined);
  }
  async function sidecarInvoke<T>(channel: string, args: unknown[]): Promise<T> {
    await connect(port, token);
    const id = ++nextId;
    // JSON can't represent undefined: send a sentinel the server maps back.
    const wireArgs = args.map((a) => (a === undefined ? { __modus_undefined: true } : a));
    return await new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: (v) => resolve(v as T), reject });
      socket?.send(JSON.stringify({ type: "invoke", id, channel, args: wireArgs }));
    });
  }

  // Temporary shadow: after Rust accepts workspace:select, the sidecar handler still
  // runs to feed its legacy selection map and CodeGraph
  // warmup. Remove once those consumers move to Rust.
  const sidecarShadowedChannels = new Set(["workspace:select"]);

  return {
    invoke: async <T = unknown>(channel: string, ...args: unknown[]) => {
      const command = tauriCommands[channel];
      if (command) {
        const result = await (orderedTerminalCommands.has(command)
          ? orderedTerminalInvoke<T>(command, args)
          : tauriInvoke<T>(command, args));
        return sidecarShadowedChannels.has(channel)
          ? await sidecarInvoke<T>(channel, args)
          : result;
      }
      return await sidecarInvoke<T>(channel, args);
    },
    on: (channel: string, listener: ModusListener) => {
      if (tauriEvents.has(channel) && !tauriEventsHooked.has(channel)) {
        tauriEventsHooked.add(channel);
        void import("@tauri-apps/api/event").then(({ listen }) =>
          listen(channel, (evt) => {
            for (const l of listeners.get(channel) ?? []) {
              l({}, evt.payload);
            }
          }),
        );
      }
      let set = listeners.get(channel);
      if (!set) {
        set = new Set();
        listeners.set(channel, set);
      }
      set.add(listener);
      if (channel === "browser:frame" && latestBrowserFrames.size > 0) {
        queueMicrotask(() => {
          if (!listeners.get(channel)?.has(listener)) return;
          for (const frame of latestBrowserFrames.values()) {
            listener({}, frame);
          }
        });
      }
    },
    removeListener: (channel: string, listener: ModusListener) => {
      listeners.get(channel)?.delete(listener);
    },
    env,
  };
}
