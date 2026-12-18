// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { ReviewDeliveryResult } from "../../../../shared/review-delivery";
import { ReviewRuntimeSetting } from "../settings/ReviewRuntimeSetting";
import { ReviewDetails } from "./ReviewDetails";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.lang = "";
});

const result: ReviewDeliveryResult = {
  schemaVersion: 1,
  runId: "run",
  resultId: "result",
  originSessionId: "parent",
  originAgentRunId: null,
  originMessageId: null,
  attemptId: "attempt",
  executionStatus: "completed",
  sourceSnapshotId: "snapshot",
  testVerdict: "not_run",
  evidenceStatus: "partial",
  coverageStatus: "partial",
  reviewVerdict: "inconclusive",
  artifactRefs: [
    { artifactId: "trace-1", kind: "trace", completeness: "partial", attemptId: "attempt" },
  ],
  artifactImportFailures: [
    {
      artifactId: "video-1",
      reasonCode: "quota_exceeded",
      completeness: "incomplete_quota",
      attemptId: "attempt",
    },
  ],
  summary: "Review",
  persistedAt: "2026-12-18T00:00:00Z",
};

it("shows the sealed verdict immediately and refreshes scoped Kiri release evidence on demand", async () => {
  document.documentElement.lang = "pt-BR";
  const info = (release: string) => ({
    runtime: { prepared: true, release, localFallback: false },
    commands: [],
    tests: [],
    artifacts: [{ id: "trace-1", bytes: 20, sha256: "abcd" }],
    truncated: false,
    reason: null,
  });
  const inspectResult = vi
    .fn()
    .mockResolvedValueOnce(info("pending"))
    .mockResolvedValueOnce(info("confirmed"));
  vi.stubGlobal("modus", { review: { inspectResult } });
  const { container } = render(<ReviewDetails result={result} />);
  expect(screen.getByText(/Não executados/)).toBeTruthy();
  expect(inspectResult).not.toHaveBeenCalled();
  const element = container.querySelector("details");
  if (!element) throw Error("Expected expandable evidence");
  element.open = true;
  fireEvent(element, new Event("toggle"));
  await screen.findByText(/Liberação pendente/);
  expect(inspectResult).toHaveBeenCalledWith({
    originSessionId: "parent",
    originAgentRunId: null,
    runId: "run",
    resultId: "result",
  });
  expect(screen.getByText(/Kiri preparado/)).toBeTruthy();
  expect(screen.getByText(/Cota de importação excedida/)).toBeTruthy();
  expect(screen.getByText(/abcd/)).toBeTruthy();
  expect(screen.queryByText(/executados no Kiri/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Atualizar registros" }));
  await screen.findByText(/Liberação confirmada/);
  expect(screen.getByText(/Não executados/)).toBeTruthy();
});

it("loads Kiri disabled and uses the saved profile only after a deliberate toggle", async () => {
  const saved = { enabled: false, compatibleProfileKey: "linux-x64/reviewer-profile-v1" };
  const setRuntimeConfig = vi
    .fn()
    .mockResolvedValueOnce({ ...saved, enabled: true })
    .mockRejectedValueOnce(Error("failed"));
  vi.stubGlobal("modus", {
    review: { getRuntimeConfig: vi.fn(async () => saved), setRuntimeConfig },
  });
  const user = userEvent.setup();
  render(<ReviewRuntimeSetting />);
  const control = screen.getByRole("switch", { name: /Kiri/ });
  await waitFor(() => expect(control.hasAttribute("disabled")).toBe(false));
  expect(setRuntimeConfig).not.toHaveBeenCalled();
  await user.click(control);
  expect(setRuntimeConfig).toHaveBeenCalledWith({ ...saved, enabled: true });
  await waitFor(() => expect(control.getAttribute("aria-checked")).toBe("true"));
  await user.click(control);
  await screen.findByText(/Could not load or save/);
  expect(control.getAttribute("aria-checked")).toBe("true");
});
