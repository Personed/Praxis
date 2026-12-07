import { describe, expect, it } from "vitest";
import cases from "../../../../../crates/modus-permission-core/tests/fixtures/permission-pure-cases.json";
import { denialTargetSuffix, effectivePermissionDecision } from "./permission-broker";
import {
  approvalModeStateFrom,
  normalizeApprovalCwdFrom,
  normalizePermissionTarget,
  permissionDecisionEnvelope,
  projectApprovalModeKeyFrom,
  resolveApprovalMode,
  validatePermissionDecisionScope,
  workspaceAllowLookupInput,
} from "./permission-store";

describe("permission Rust parity fixtures", () => {
  it("matches pure permission behavior", () => {
    for (const c of cases.normalizeTarget)
      expect(normalizePermissionTarget(c.input)).toBe(c.output);
    for (const c of cases.normalizeCwd)
      expect(normalizeApprovalCwdFrom(c.cwd, c.base)).toBe(c.output);
    for (const c of cases.projectModeKey)
      expect(projectApprovalModeKeyFrom(c.cwd, c.base)).toBe(c.output);
    for (const c of cases.scopeValidation) {
      const run = () => validatePermissionDecisionScope(c.decision as never, c.scope as never);
      if (c.error) expect(run).toThrow(c.error);
      else expect(run).not.toThrow();
    }
    for (const c of cases.effectiveDecision) {
      expect(
        effectivePermissionDecision(c.decision as never, c.scope as never, c.action as never),
      ).toBe(c.output);
    }
    for (const c of cases.denialSuffix) expect(denialTargetSuffix(c.input)).toBe(c.output);
    for (const c of cases.decisionEnvelope) {
      const actual = permissionDecisionEnvelope(c.input as never);
      expect(actual).toEqual(c.output);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(c.output));
    }
    for (const c of cases.approvalMode) {
      const project = c.project ?? undefined;
      expect(resolveApprovalMode(c.global as never, project as never)).toBe(c.resolved);
      const state = approvalModeStateFrom(c.global as never, project as never);
      expect(state).toEqual(c.state);
      expect(JSON.stringify(state)).toBe(JSON.stringify(c.state));
    }
    for (const c of cases.workspaceLookup) {
      const actual =
        workspaceAllowLookupInput(
          c.input.action as never,
          c.input.target,
          c.input.workspaceId,
          c.input.toolName,
        ) ?? null;
      expect(actual).toEqual(c.output);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(c.output));
    }
  });
});
