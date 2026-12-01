import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendComposerImages,
  composerImageDataUrlPayload,
  composerImageFileName,
  composerImagesToAttachments,
  editedComposerImageName,
  isAcceptedComposerImageFile,
  removeComposerImage,
  updateComposerImage,
} from "./composerImagesModel";
import {
  mentionEditorPartsSnapshot,
  mentionEditorSeedNodes,
  mentionEditorSeedSnapshot,
  mentionEditorSnapshot,
  mentionReplaceStart,
  mentionTextPosition,
  readMentionEditorNodes,
  shouldReseedMentionEditor,
} from "./mentionEditorModel";
import { isMentionCategoryRoot, mentionSearchRequest } from "./mentionMenuModel";
import {
  isModelRunActiveError,
  promptBarModels,
  savedSessionEffort,
  sessionModelSaveRequest,
  sessionModelSelectorsState,
} from "./sessionModelSelectorsModel";
import { clampSlashActiveIndex } from "./slashMenuModel";

type ComposerModelsFixture = {
  version: number;
  // biome-ignore lint/suspicious/noExplicitAny: fixture inputs are validated by the expected values.
  cases: { name: string; operation: string; input: any; expected: unknown }[];
};

// biome-ignore lint/suspicious/noExplicitAny: fixture inputs are validated by the expected values.
function run(operation: string, input: any): unknown {
  switch (operation) {
    case "imageAccepted":
      return isAcceptedComposerImageFile(input.file);
    case "imageFileName":
      return composerImageFileName(input.name);
    case "appendImages":
      return appendComposerImages(input.current, input.accepted);
    case "removeImage":
      return removeComposerImage(input.current, input.id);
    case "editedName":
      return editedComposerImageName(input.name);
    case "updateImage":
      return updateComposerImage(input.current, input.id, input.dataUrl, input.mimeType);
    case "dataUrlPayload":
      return composerImageDataUrlPayload(input.dataUrl);
    case "imagesToAttachments":
      return composerImagesToAttachments(input.images);
    case "promptBarModels":
      return promptBarModels(input.models);
    case "selectorsState":
      return sessionModelSelectorsState(input);
    case "saveRequest":
      return sessionModelSaveRequest(input.sessionId, input.model, input.thinkingVariant);
    case "savedEffort":
      return savedSessionEffort(input.sessionId, input.model, input.thinkingVariant) ?? null;
    case "runActiveError":
      return isModelRunActiveError(input.message);
    case "readNodes":
      return readMentionEditorNodes(input.nodes);
    case "snapshot":
      return mentionEditorSnapshot(input.text, input.items, input.skills);
    case "partsSnapshot":
      return mentionEditorPartsSnapshot(input.parts);
    case "seedSnapshot":
      return mentionEditorSeedSnapshot(input);
    case "shouldReseed":
      return shouldReseedMentionEditor(input.next, input.last, input.lastParts);
    case "seedNodes":
      return mentionEditorSeedNodes(input);
    case "replaceStart":
      return mentionReplaceStart(input.textBeforeCaretLength, input.replaceLen);
    case "textPosition":
      return mentionTextPosition(input.lengths, input.target) ?? null;
    case "mentionSearch":
      return mentionSearchRequest(input) ?? null;
    case "categoryRoot":
      return isMentionCategoryRoot(input.view, input.query);
    case "slashIndex":
      return clampSlashActiveIndex(input.index, input.count);
    default:
      throw new Error(`unknown operation ${operation}`);
  }
}

describe("composer models shared contract", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/composer/composer-models.cases.json"),
      "utf8",
    ),
  ) as ComposerModelsFixture;

  it("uses the versioned fixture format", () => {
    expect(fixture.version).toBe(1);
    expect(fixture.cases.length).toBe(61);
  });

  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      expect(run(testCase.operation, testCase.input)).toEqual(testCase.expected);
    });
  }
});
