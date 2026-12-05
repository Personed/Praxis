import { randomUUID } from "node:crypto";
import { resolve as resolvePath } from "node:path";
import { DEFAULT_APPROVAL_MODE, isApprovalMode } from "../../shared/approval";
import type {
  ApprovalMode,
  ApprovalModeState,
  PermissionAction,
  PermissionDecision,
} from "../../shared/contracts";
import { getDatabase } from "../db/database";

type PermissionRow = {
  id: string;
  action: PermissionAction;
  target: string;
  decision: PermissionDecision["decision"];
  created_at: string;
  workspace_id?: string | null;
  tool_name?: string | null;
};

export type PermissionDecisionScope = {
  workspaceId?: string;
  toolName?: string;
};

export type { ApprovalModeState };

export function normalizePermissionTarget(target: string): string {
  // Paths and quoted command arguments can contain meaningful whitespace.
  // Approval keys therefore preserve the full target verbatim.
  return target;
}

/** Stable key fragment for project-scoped approval overrides. */
export function normalizeApprovalCwdFrom(cwd: string, baseCwd: string): string {
  return resolvePath(baseCwd, cwd).replace(/\\/g, "/").replace(/\/+$/, "");
}

export function normalizeApprovalCwd(cwd: string): string {
  return normalizeApprovalCwdFrom(cwd, process.cwd());
}

export function projectApprovalModeKeyFrom(cwd: string, baseCwd: string): string {
  return `approval_mode:cwd:${normalizeApprovalCwdFrom(cwd, baseCwd)}`;
}

export function validatePermissionDecisionScope(
  decision: PermissionDecision["decision"],
  scope: PermissionDecisionScope = {},
): void {
  if (decision === "allow-workspace" && (!scope.workspaceId?.trim() || !scope.toolName?.trim())) {
    throw new Error("Workspace and tool identity are required for workspace grants.");
  }
}

export function permissionDecisionEnvelope(input: {
  id: string;
  action: PermissionAction;
  target: string;
  decision: PermissionDecision["decision"];
  createdAt: string;
}): PermissionDecision {
  return {
    id: input.id,
    action: input.action,
    target: normalizePermissionTarget(input.target),
    decision: input.decision,
    createdAt: input.createdAt,
  };
}

export function resolveApprovalMode(
  global: ApprovalMode,
  project: ApprovalMode | undefined,
): ApprovalMode {
  return project ?? global;
}

export function approvalModeStateFrom(
  global: ApprovalMode,
  project: ApprovalMode | undefined,
): ApprovalModeState {
  return {
    global,
    project: project ?? null,
    effective: resolveApprovalMode(global, project),
  };
}

export function workspaceAllowLookupInput(
  action: PermissionAction,
  target: string,
  workspaceId: string,
  toolName: string,
) {
  if (!workspaceId.trim() || !toolName.trim()) return undefined;
  return { action, target: normalizePermissionTarget(target), workspaceId, toolName };
}

function toPermission(row: PermissionRow): PermissionDecision {
  return {
    id: row.id,
    action: row.action,
    target: row.target,
    decision: row.decision,
    createdAt: row.created_at,
  };
}

export function recordPermissionDecision(
  action: PermissionAction,
  target: string,
  decision: PermissionDecision["decision"],
  scope: PermissionDecisionScope = {},
): PermissionDecision {
  validatePermissionDecisionScope(decision, scope);

  const entry = permissionDecisionEnvelope({
    id: randomUUID(),
    action,
    target,
    decision,
    createdAt: new Date().toISOString(),
  });

  getDatabase()
    .prepare(
      `insert into permissions (id, action, target, decision, created_at, workspace_id, tool_name)
       values (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      entry.id,
      entry.action,
      entry.target,
      entry.decision,
      entry.createdAt,
      scope.workspaceId ?? null,
      scope.toolName ?? null,
    );

  return entry;
}

/** Global approval mode key (persisted in app_settings). */
const APPROVAL_MODE_KEY = "approval_mode";

function projectApprovalModeKey(cwd: string): string {
  return projectApprovalModeKeyFrom(cwd, process.cwd());
}

function readSetting(key: string): string | undefined {
  const row = getDatabase().prepare("select value from app_settings where key = ?").get(key) as
    | { value: string | null }
    | undefined;
  return row?.value ?? undefined;
}

function writeSetting(key: string, value: string): void {
  getDatabase()
    .prepare(
      `insert into app_settings (key, value, updated_at)
       values (?, ?, ?)
       on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, value, new Date().toISOString());
}

function deleteSetting(key: string): void {
  getDatabase().prepare("delete from app_settings where key = ?").run(key);
}

/** User setting "Ask before acting when the target is missing" (intent gate). Default on. */
const ASK_MISSING_TARGET_KEY = "intent_gate.ask_missing_target";

export function getAskMissingTarget(): boolean {
  return readSetting(ASK_MISSING_TARGET_KEY) !== "false";
}

export function setAskMissingTarget(enabled: boolean): boolean {
  writeSetting(ASK_MISSING_TARGET_KEY, enabled ? "true" : "false");
  return enabled;
}

/** Explicit user opt-in for adaptive read-only child auto-spawn. Default off. */
const ADAPTIVE_AUTO_SPAWN_KEY = "adaptive.auto_spawn_enabled";

export function getAdaptiveAutoSpawn(): boolean {
  return readSetting(ADAPTIVE_AUTO_SPAWN_KEY) === "true";
}

export function setAdaptiveAutoSpawn(enabled: boolean): boolean {
  writeSetting(ADAPTIVE_AUTO_SPAWN_KEY, enabled ? "true" : "false");
  return enabled;
}

export function getGlobalApprovalMode(): ApprovalMode {
  const value = readSetting(APPROVAL_MODE_KEY);
  return isApprovalMode(value) ? value : DEFAULT_APPROVAL_MODE;
}

export function setGlobalApprovalMode(mode: ApprovalMode): ApprovalMode {
  writeSetting(APPROVAL_MODE_KEY, mode);
  return mode;
}

export function getProjectApprovalMode(cwd: string): ApprovalMode | undefined {
  const value = readSetting(projectApprovalModeKey(cwd));
  return isApprovalMode(value) ? value : undefined;
}

export function setProjectApprovalMode(cwd: string, mode: ApprovalMode): ApprovalMode {
  writeSetting(projectApprovalModeKey(cwd), mode);
  return mode;
}

export function clearProjectApprovalMode(cwd: string): void {
  deleteSetting(projectApprovalModeKey(cwd));
}

/**
 * Resolve the approval mode for a session cwd:
 * project override → global → builtin default.
 * Omit cwd to read the global default only.
 */
export function getApprovalMode(cwd?: string): ApprovalMode {
  const project = cwd ? getProjectApprovalMode(cwd) : undefined;
  return resolveApprovalMode(getGlobalApprovalMode(), project);
}

/** Settings / IPC snapshot: effective + layers. */
export function getApprovalModeState(cwd?: string): ApprovalModeState {
  const global = getGlobalApprovalMode();
  const project = cwd ? (getProjectApprovalMode(cwd) ?? null) : null;
  return approvalModeStateFrom(global, project ?? undefined);
}

export function findWorkspaceAllowDecision(
  action: PermissionAction,
  target: string,
  workspaceId: string,
  toolName: string,
): PermissionDecision | undefined {
  const lookup = workspaceAllowLookupInput(action, target, workspaceId, toolName);
  if (!lookup) return undefined;
  const row = getDatabase()
    .prepare(
      `select id, action, target, decision, created_at
       from permissions
       where workspace_id = ? and tool_name = ?
         and action = ? and target = ? and decision = 'allow-workspace'
       order by created_at desc
       limit 1`,
    )
    .get(lookup.workspaceId, lookup.toolName, lookup.action, lookup.target) as
    | PermissionRow
    | undefined;

  return row ? toPermission(row) : undefined;
}
