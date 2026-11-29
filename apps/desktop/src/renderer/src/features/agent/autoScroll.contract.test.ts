import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  canScroll,
  distanceFromBottom,
  shouldAutoFollow,
  shouldPinOnEnd,
  shouldShowScrollToLatest,
} from "./useAutoScroll";

type Fixture = {
  version: number;
  cases: {
    name: string;
    operation: string;
    input: Record<string, number | boolean>;
    expected: unknown;
  }[];
};
const element = (input: Record<string, number | boolean>) =>
  ({
    scrollHeight: input.scrollHeight,
    clientHeight: input.clientHeight,
    scrollTop: input.scrollTop,
  }) as HTMLElement;

describe("auto-scroll shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/auto-scroll.cases.json"),
      "utf8",
    ),
  ) as Fixture;
  it("uses the versioned fixture format", () => expect(fixture.version).toBe(1));
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input;
      const actual =
        testCase.operation === "distance"
          ? distanceFromBottom(element(input))
          : testCase.operation === "can-scroll"
            ? canScroll(element(input))
            : testCase.operation === "show-latest"
              ? shouldShowScrollToLatest(Number(input.distance), Number(input.viewportHeight))
              : testCase.operation === "auto-follow"
                ? shouldAutoFollow(Boolean(input.working), Boolean(input.userScrolled))
                : shouldPinOnEnd(
                    Boolean(input.wasWorking),
                    Boolean(input.working),
                    Boolean(input.userScrolled),
                  );
      expect(actual).toEqual(testCase.expected);
    });
  }
});
