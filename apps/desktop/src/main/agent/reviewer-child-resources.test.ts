import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createReviewerChildResources,
  reviewerChildSystemPrompt,
} from "./reviewer-child-resources";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("reviewer child resources", () => {
  it("loads only the fixed read-only reviewer prompt without project resources", async () => {
    dir = mkdtempSync(join(tmpdir(), "reviewer-resources-"));
    writeFileSync(join(dir, "AGENTS.md"), "untrusted project instruction\n");
    writeFileSync(join(dir, "SKILL.md"), "untrusted skill\n");
    const { loader, settingsManager } = createReviewerChildResources(dir);

    await loader.reload();

    expect(loader.getSystemPrompt()).toBe(reviewerChildSystemPrompt());
    expect(loader.getAppendSystemPrompt()).toEqual([]);
    expect(loader.getAgentsFiles().agentsFiles).toEqual([]);
    expect(loader.getSkills().skills).toEqual([]);
    expect(loader.getPrompts().prompts).toEqual([]);
    expect(loader.getExtensions().extensions).toEqual([]);
    expect(settingsManager.getGlobalSettings().compaction?.enabled).toBe(false);
  });
});
