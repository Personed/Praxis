import { randomUUID } from "node:crypto";
import type {
  AgentEvent,
  PermissionAction,
  PermissionDecision,
  PermissionRequest,
} from "../../shared/contracts";
import { PendingRequestRegistry } from "../interaction/pending-requests";
import { type PermissionDecisionScope, recordPermissionDecision } from "./permission-store";

type PermissionResult = PermissionDecision & { requestId: string };

export function effectivePermissionDecision(
  decision: PermissionDecision["decision"],
  scope: PermissionDecisionScope,
  action?: PermissionAction,
): PermissionDecision["decision"] {
  // REA operations are high risk exactly because each call can install and run
  // powerful analysis tooling: the security contract is per-call approval, so
  // a workspace grant must never become durable for them.
  if (action === "rea.call" && decision === "allow-workspace") return "allow-once";
  return decision === "allow-workspace" && (!scope.workspaceId || !scope.toolName)
    ? "allow-once"
    : decision;
}

export function denialTargetSuffix(reason: string): string {
  return ` (${reason})`;
}
type PermissionContext = {
  request: PermissionRequest;
  emit(event: AgentEvent): void;
  scope: PermissionDecisionScope;
};

/** All blocking permission prompts share the generic interactive-request registry. */
const registry = new PendingRequestRegistry<PermissionResult, PermissionContext>();

function resolvedResult(
  context: PermissionContext,
  decision: PermissionDecision["decision"],
  targetSuffix = "",
  expired = false,
): PermissionResult {
  // A request without a host-verified workspace can be approved for this call,
  // but must never create a durable workspace grant.
  const effectiveDecision = effectivePermissionDecision(
    decision,
    context.scope,
    context.request.action,
  );
  const result = {
    ...recordPermissionDecision(
      context.request.action,
      `${context.request.target}${targetSuffix}`,
      effectiveDecision,
      context.scope,
    ),
    requestId: context.request.id,
  };
  if (context.request.sessionId) {
    context.emit({
      type: "permission.resolved",
      sessionId: context.request.sessionId,
      requestId: context.request.id,
      decision: effectiveDecision,
      ...(expired ? { expired: true } : {}),
    });
  }
  return result;
}

export const PERMISSION_TIMEOUT_MS = 120_000;

export async function requestPermission(input: {
  sessionId: string;
  runId?: string;
  workspaceId?: string;
  toolName?: string;
  action: PermissionAction;
  target: string;
  reason: string;
  summary?: string;
  details?: string;
  timeoutMs?: number;
  emit(event: AgentEvent): void;
}): Promise<PermissionResult> {
  const timeoutMs = input.timeoutMs ?? PERMISSION_TIMEOUT_MS;
  const request: PermissionRequest = {
    id: randomUUID(),
    sessionId: input.sessionId,
    action: input.action,
    target: input.target,
    reason: input.reason,
    severity: "danger",
    expiresAt: Date.now() + timeoutMs,
  };
  if (input.summary !== undefined) request.summary = input.summary;
  if (input.details !== undefined) request.details = input.details;
  if (input.runId !== undefined) request.runId = input.runId;

  input.emit({ type: "permission.requested", sessionId: input.sessionId, request });

  return await registry.open({
    id: request.id,
    sessionId: input.sessionId,
    context: {
      request,
      emit: input.emit,
      scope: {
        ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
        ...(input.toolName === undefined ? {} : { toolName: input.toolName }),
      },
    },
    timeoutMs,
    onTimeout: (context) => resolvedResult(context, "deny", "", true),
  });
}

export function resolvePermissionRequest(
  requestId: string,
  decision: PermissionDecision["decision"],
): PermissionResult | undefined {
  return registry.settle(requestId, (context) => resolvedResult(context, decision));
}

export function denyPendingPermissionRequests(reason = "Window closed"): void {
  registry.cancelAll((context) => resolvedResult(context, "deny", denialTargetSuffix(reason)));
}

export function denyPendingPermissionRequestsForSession(sessionId: string, reason: string): void {
  registry.cancelForSession(sessionId, (context) =>
    resolvedResult(context, "deny", denialTargetSuffix(reason)),
  );
}
