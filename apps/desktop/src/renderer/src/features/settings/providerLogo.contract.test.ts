import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createProviderLogoResolver,
  hexLuminance,
  normalizeProviderLogoKey,
  providerLogoColor,
  providerLogoFallbackLabel,
  resolveProviderLogoFill,
} from "./providerLogoRegistry";

type Fixture = {
  version: number;
  cases: { name: string; operation: string; input: unknown; expected: unknown }[];
};

describe("provider logo shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/provider-logo.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input as Record<string, unknown>;
      let actual: unknown;
      switch (testCase.operation) {
        case "normalize":
          actual = normalizeProviderLogoKey(input.value as string);
          break;
        case "resolve":
          actual =
            createProviderLogoResolver(new Set(input.available as string[]))(
              input.provider as string,
              input.name as string | undefined,
            ) ?? null;
          break;
        case "fallback":
          actual = providerLogoFallbackLabel(
            input.provider as string,
            input.name as string | undefined,
          );
          break;
        case "luminance":
          actual = hexLuminance(input.color as string) ?? null;
          break;
        case "fill":
          actual = resolveProviderLogoFill(input.color as string);
          break;
        default:
          actual = providerLogoColor(input.provider as string, input.logoKey as string);
      }
      expect(actual).toEqual(testCase.expected);
    });
  }
});
