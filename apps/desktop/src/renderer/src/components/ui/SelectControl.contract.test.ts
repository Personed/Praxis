import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  decodeSelectControlValue,
  encodeSelectControlValue,
  type SelectControlGroup,
  type SelectControlOption,
  selectControlDisplayLabel,
  selectControlValue,
} from "./SelectControl";

type Case = {
  kind: "encode" | "decode" | "model";
  input: {
    value?: string | null;
    options?: SelectControlOption<string>[];
    groups?: SelectControlGroup<string>[];
    placeholder?: string;
  };
  expected: unknown;
};

describe("select control Rust contract cases", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/select-control.cases.json"),
      "utf8",
    ),
  ) as { cases: Case[] };

  it.each(fixture.cases)("matches %#", (testCase) => {
    const input = testCase.input;
    if (testCase.kind === "encode") {
      expect(encodeSelectControlValue(input.value ?? "")).toBe(testCase.expected);
      return;
    }
    if (testCase.kind === "decode") {
      expect(decodeSelectControlValue(input.value ?? "")).toBe(testCase.expected);
      return;
    }
    const options = input.options ?? [];
    const groups = input.groups ?? [];
    const allOptions = [...options, ...groups.flatMap((group) => group.options)];
    const hasEmptyOption = allOptions.some((option) => option.value === "");
    const selectedValue = selectControlValue(input.value, hasEmptyOption);
    expect({
      hasEmptyOption,
      selectedValue,
      label: selectControlDisplayLabel(allOptions, selectedValue, input.placeholder ?? ""),
    }).toEqual(testCase.expected);
  });
});
