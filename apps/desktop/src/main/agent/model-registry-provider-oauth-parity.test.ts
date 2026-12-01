import { describe, expect, it } from "vitest";
import cases from "../../../../../crates/modus-model-registry/tests/fixtures/provider-oauth-cases.json";
import { CredentialGuard } from "./harness/plugin/credential-guard";
import { removeRejectedAntigravityCredentialData } from "./model-service";
import {
  antigravityCredentialsMatch,
  antigravityPiCredentials,
  antigravityProjectId,
  antigravitySuppliedTokenSet,
  base64Url,
  oauthError,
  oauthRefreshDecision,
  parseAntigravityTokenResponse,
} from "./providers/antigravity-oauth";

function hex(input: string): Uint8Array {
  return new Uint8Array((input.match(/../g) ?? []).map((part) => Number.parseInt(part, 16)));
}
function expectJson(actual: unknown, expected: unknown, label: string): void {
  expect(actual, label).toEqual(expected);
  expect(JSON.stringify(actual), `${label} key order`).toBe(JSON.stringify(expected));
}
describe("provider OAuth Rust parity fixtures", () => {
  it("matches pure OAuth/credential transformations", () => {
    for (const c of cases.base64url) expect(base64Url(hex(c.hex))).toBe(c.output);
    for (const c of cases.oauthErrors) {
      const error = oauthError(c.payload, c.status);
      expectJson(
        {
          message: error.message,
          status: c.status,
          code: error.code ?? null,
          permanent: error.permanent,
        },
        c.output,
        "oauth error",
      );
    }
    for (const c of cases.tokenResponses) {
      try {
        expectJson(
          parseAntigravityTokenResponse(c.payload, c.now, c.fallback, c.current),
          c.output,
          "token response",
        );
      } catch (error) {
        expect((error as Error).message).toBe(c.error);
      }
    }
    for (const c of cases.projectIds) expect(antigravityProjectId(c.input) ?? null).toBe(c.output);
    for (const c of cases.piCredentials)
      expectJson(
        antigravityPiCredentials(c.tokens as never, c.project ?? null),
        c.output,
        "pi credentials",
      );
    for (const c of cases.credentialMatches)
      expect(
        antigravityCredentialsMatch(
          c.current as never,
          c.supplied as never,
          c.currentProject ?? null,
          c.suppliedProject ?? null,
        ),
      ).toBe(c.output);
    for (const c of cases.suppliedTokenSets)
      expectJson(antigravitySuppliedTokenSet(c.input as never), c.output, "supplied token set");
    for (const c of cases.refreshDecisions)
      expect(
        oauthRefreshDecision({ type: c.type ?? undefined, expires: c.expires } as never, c.now),
      ).toBe(c.output);
    for (const c of cases.removeRejected)
      expectJson(
        removeRejectedAntigravityCredentialData(c.content, c.rejected as never),
        c.output,
        "remove rejected",
      );
    for (const c of cases.sensitiveEnvKeys)
      expect(CredentialGuard.isSensitiveEnvKey(c.input)).toBe(c.output);
    for (const c of cases.filterEnv)
      expectJson(CredentialGuard.filterEnv(c.input as never, c.allowed), c.output, "filter env");
    for (const c of cases.maskSecrets) expect(CredentialGuard.maskSecret(c.input)).toBe(c.output);
  });
});
