// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReviewDeliveryResult, ReviewDetailPage } from "../../../../shared/review-delivery";
import { ReviewResultCard } from "./ReviewResultCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps incomplete evidence visible and pages attempts from the delivered origin", async () => {
  const result: ReviewDeliveryResult = {
    schemaVersion: 1,
    runId: "review",
    resultId: "result",
    attemptId: "attempt-2",
    originSessionId: "native-origin",
    originAgentRunId: "original-turn",
    originMessageId: "request-message",
    sourceSnapshotId: "sha256:examined-bytes",
    executionStatus: "completed",
    reviewVerdict: "inconclusive",
    coverageStatus: "partial",
    testVerdict: "not_run",
    evidenceStatus: "incomplete",
    summary: "Browser setup prevented the remaining checks.",
    artifactRefs: [
      { artifactId: "capture", attemptId: "attempt-2", kind: "video", completeness: "partial" },
    ],
    persistedAt: "2026-12-07T15:30:00Z",
  };
  const cursor = { resultId: result.resultId, section: "attempts", after: 1, through: 2 } as const;
  const load = vi
    .fn<() => Promise<ReviewDetailPage>>()
    .mockResolvedValueOnce({
      items: [
        { kind: "attempt", id: "attempt-1", sequence: 1, status: "failed", retryOfAttemptId: null },
      ],
      nextCursor: cursor,
    })
    .mockResolvedValueOnce({
      items: [
        {
          kind: "attempt",
          id: "attempt-2",
          sequence: 2,
          status: "completed",
          retryOfAttemptId: "attempt-1",
        },
      ],
      nextCursor: null,
    });
  vi.stubGlobal("modus", { agent: { reviewResultDetails: load } });

  render(<ReviewResultCard result={result} />);
  expect(screen.getByText("Incomplete")).toBeTruthy();
  expect(screen.getByText("Not run")).toBeTruthy();
  expect(screen.getByText("sha256:examined-bytes")).toBeTruthy();
  expect(load).not.toHaveBeenCalled();
  const attempts = screen.getByText("Attempts").closest("details");
  if (!attempts) throw new Error("Expected attempt disclosure");
  attempts.open = true;
  fireEvent(attempts, new Event("toggle"));
  const more = await screen.findByRole("button", { name: "Load more" });
  fireEvent.click(more);
  await waitFor(() => expect(screen.getByText("Attempt 2")).toBeTruthy());
  expect(screen.getByText("Attempt 1")).toBeTruthy();
  expect(load).toHaveBeenNthCalledWith(2, {
    runId: result.runId,
    resultId: result.resultId,
    originSessionId: result.originSessionId,
    originAgentRunId: result.originAgentRunId,
    section: "attempts",
    cursor,
  });
});
