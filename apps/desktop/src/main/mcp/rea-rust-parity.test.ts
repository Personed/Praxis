import { describe, expect, it } from "vitest";
import cases from "../../../../../crates/modus-rea-core/tests/fixtures/rea-pure-cases.json";
import { isSupportedNodeVersion, versionToken } from "./rea-prerequisites";
import {
  boundedResult,
  jsonByteLength,
  normalizeTools,
  ownerKey,
  reaCallAdmission,
  reaCatalogPage,
  reaWorkerAdmission,
  safeEnvironmentFrom,
} from "./rea-session-manager";
import { parseReaSettingsContent, serializeReaSettings } from "./rea-settings";
import { reaSupervisorCandidates, resolveReaSupervisorPathFrom } from "./rea-supervisor-path";

function expectJson(actual: unknown, expected: unknown): void {
  expect(actual).toEqual(expected);
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

describe("REA Rust parity fixtures", () => {
  it("matches pure REA behavior", () => {
    for (const c of cases.ownerKeys)
      expect(ownerKey({ sessionId: c.sessionId, generation: c.generation })).toBe(c.output);
    for (const c of cases.safeEnvironment)
      expectJson(safeEnvironmentFrom(c.env as never, c.cache), c.output);
    for (const c of cases.normalizeTools) expectJson(normalizeTools(c.input as never), c.output);
    for (const c of cases.jsonByteLength) expect(jsonByteLength(c.input)).toBe(c.output);
    for (const c of cases.catalogPages)
      expectJson(reaCatalogPage(c.tools as never, c.query), c.output);
    for (const c of cases.workerAdmission)
      expectJson(
        reaWorkerAdmission({
          hasExistingActiveWorker: c.active,
          hasRetiredExistingWorker: c.retired,
          workerCount: c.count,
        }),
        c.output,
      );
    for (const c of cases.callAdmission)
      expectJson(reaCallAdmission({ callActive: c.active, queuedCalls: c.queued }), c.output);
    for (const c of cases.nodeVersions) expect(isSupportedNodeVersion(c.input)).toBe(c.output);
    for (const c of cases.versionTokens) expect(versionToken(c.input)).toBe(c.output);
    for (const c of cases.settings) expectJson(parseReaSettingsContent(c.content), c.output);
    for (const c of cases.serializeSettings) expect(serializeReaSettings(c.enabled)).toBe(c.output);
    for (const c of cases.supervisor) {
      const input = { ...c.input, platform: c.input.platform as NodeJS.Platform };
      expect(reaSupervisorCandidates(input)).toEqual(c.candidates);
      const existing = new Set(c.existing);
      try {
        expect(resolveReaSupervisorPathFrom(input, (candidate) => existing.has(candidate))).toBe(
          c.output,
        );
      } catch (error) {
        expect((error as Error).message).toBe(c.error);
      }
    }
    for (const c of cases.boundedSmall) expectJson(boundedResult(c.input as never), c.output);
    const large = cases.boundedLarge;
    const input = { content: [{ type: "text", text: large.repeat.repeat(large.count) }] };
    const output = boundedResult(input as never) as {
      content: Array<{ type: string; text: string }>;
    };
    expect(jsonByteLength(output)).toBeLessThanOrEqual(large.maxBytes);
    expect(output.content[0]?.type).toBe("text");
    expect(output.content[0]?.text.endsWith(large.marker)).toBe(true);
  });
});
