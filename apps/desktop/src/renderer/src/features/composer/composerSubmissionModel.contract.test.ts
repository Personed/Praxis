import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type {
  AgentMode,
  ContextItem,
  PromptDelivery,
  PromptImageAttachment,
} from "../../../../shared/contracts";
import { buildComposerSubmission, type ComposerDraft } from "./composerSubmissionModel";

type SubmissionFixture = {
  version: number;
  cases: {
    name: string;
    input: {
      draft: ComposerDraft;
      contextItems?: ContextItem[];
      attachments?: PromptImageAttachment[];
      delivery?: PromptDelivery;
      mode: AgentMode;
      canSubmit: boolean;
      submissionInFlight: boolean;
      modelSelected: boolean;
    };
    expected: unknown;
  }[];
};

describe("composer submission shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/composer/submission.cases.json"),
      "utf8",
    ),
  ) as SubmissionFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const input = testCase.input;
      expect(
        buildComposerSubmission({
          draft: input.draft,
          contextItems: input.contextItems ?? [],
          attachments: input.attachments ?? [],
          delivery: input.delivery,
          mode: input.mode,
          canSubmit: input.canSubmit,
          submissionInFlight: input.submissionInFlight,
          modelSelected: input.modelSelected,
        }),
      ).toEqual(testCase.expected);
    });
  }
});
