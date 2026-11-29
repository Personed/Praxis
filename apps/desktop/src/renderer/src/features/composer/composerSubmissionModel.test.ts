import { describe, expect, it } from "vitest";
import {
  buildComposerSubmission,
  type ComposerDraft,
  createEmptyComposerDraft,
  isContextSnapshot,
  isDraftSnapshot,
  shouldResetSubmittedDraft,
} from "./composerSubmissionModel";

const baseDraft: ComposerDraft = {
  value: "  explain this  ",
  images: [],
  selectedSkills: [],
};

function submissionInput(draft: ComposerDraft) {
  return {
    draft,
    contextItems: [],
    attachments: [],
    delivery: undefined,
    mode: "build" as const,
    canSubmit: true,
    submissionInFlight: false,
    modelSelected: true,
  };
}

describe("buildComposerSubmission", () => {
  it("rejects empty or unavailable submissions", () => {
    expect(buildComposerSubmission(submissionInput(createEmptyComposerDraft()))).toBeNull();
    expect(
      buildComposerSubmission({ ...submissionInput(baseDraft), submissionInFlight: true }),
    ).toBeNull();
    expect(
      buildComposerSubmission({ ...submissionInput(baseDraft), modelSelected: false }),
    ).toBeNull();
  });

  it("builds the text payload with delivery and mode", () => {
    expect(buildComposerSubmission({ ...submissionInput(baseDraft), delivery: "steer" })).toEqual({
      message: "explain this",
      contextItems: [],
      delivery: "steer",
      attachments: undefined,
      skills: undefined,
      mode: "build",
    });
  });

  it("uses provider-safe fallback text for image-only sends", () => {
    const image = {
      id: "img",
      name: "shot.png",
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,xx",
    };
    const payload = buildComposerSubmission(
      submissionInput({ value: "", images: [image], selectedSkills: [] }),
    );
    expect(payload?.message).toBe("See the attached image(s).");
  });

  it("uses skill and context fallback text when there is no text", () => {
    const withSkill = buildComposerSubmission(
      submissionInput({
        value: "",
        images: [],
        selectedSkills: [{ name: "review", path: "/repo/SKILL.md" }],
      }),
    );
    expect(withSkill?.message).toBe("Use the selected skill(s).");

    const withContext = buildComposerSubmission({
      ...submissionInput(createEmptyComposerDraft()),
      contextItems: [{ type: "project-summary" }],
    });
    expect(withContext?.message).toBe("Use the selected context.");
  });
});

describe("submission snapshots", () => {
  it("matches draft snapshots by value and object identity", () => {
    const draft = createEmptyComposerDraft();
    expect(isDraftSnapshot(draft, draft)).toBe(true);
    expect(isDraftSnapshot({ ...draft }, draft)).toBe(true);
    expect(isDraftSnapshot({ ...draft, images: [] }, draft)).toBe(false);
  });

  it("matches context snapshots by item identity", () => {
    const item = { type: "project-summary" } as const;
    expect(isContextSnapshot([item], [item])).toBe(true);
    expect(isContextSnapshot([{ type: "project-summary" }], [item])).toBe(false);
  });

  it("resets only the exact accepted draft snapshot", () => {
    const submitted = createEmptyComposerDraft();
    expect(
      shouldResetSubmittedDraft({ current: submitted, submitted, submittedDraftIsCurrent: true }),
    ).toBe(true);
    expect(
      shouldResetSubmittedDraft({
        current: { ...submitted, value: "new typing" },
        submitted,
        submittedDraftIsCurrent: true,
      }),
    ).toBe(false);
    expect(
      shouldResetSubmittedDraft({ current: submitted, submitted, submittedDraftIsCurrent: false }),
    ).toBe(false);
  });
});
