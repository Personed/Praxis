import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  personalizationDirty,
  personalizationEditMessage,
  personalizationInitialDraft,
  personalizationSaveAccepted,
  personalizationSaveDisabled,
  personalizationStatusKeys,
  personalizationTextareaValue,
} from "./personalizationModel";

type Case = {
  name: string;
  operation: string;
  input: Record<string, unknown>;
  expected: Record<string, unknown>;
};

describe("personalization settings Rust contract cases", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../../ui-contracts/settings/personalization.cases.json"),
      "utf8",
    ),
  ) as { version: number; cases: Case[] };

  it.each(fixture.cases)("%s", ({ operation, input, expected }) => {
    switch (operation) {
      case "initial-draft": {
        const state = { content: input.content as string } as Parameters<
          typeof personalizationInitialDraft
        >[0];
        const draft = personalizationInitialDraft(state);
        expect(draft).toBe(expected.draft);
        expect(personalizationDirty(state.content, draft)).toBe(expected.dirty);
        break;
      }
      case "dirty-check":
        expect(personalizationDirty(input.stateContent as string, input.draft as string)).toBe(
          expected.dirty,
        );
        break;
      case "edit-clears-message":
        expect(
          personalizationEditMessage(
            input.message as Parameters<typeof personalizationEditMessage>[0],
          ),
        ).toBe(expected.message ?? undefined);
        break;
      case "save-accepted": {
        const result = personalizationSaveAccepted({ content: input.content as string } as never);
        expect(result.draft).toBe(expected.draft);
        expect(result.message).toBe(expected.message);
        break;
      }
      case "save-disabled":
        expect(
          personalizationSaveDisabled({
            dirty: input.dirty as boolean,
            loading: input.loading as boolean,
            saving: input.saving as boolean,
          }),
        ).toBe(expected.disabled);
        break;
      case "textarea-value":
        expect(personalizationTextareaValue(input.loading as boolean, input.draft as string)).toBe(
          expected.value,
        );
        break;
      case "status-keys": {
        const keys = personalizationStatusKeys(input.overrideActive as boolean);
        expect(keys.fileKey).toBe(expected.fileKey);
        expect(keys.statusKey).toBe(expected.statusKey);
        break;
      }
      default:
        throw new Error(`unknown operation ${operation}`);
    }
  });
});
