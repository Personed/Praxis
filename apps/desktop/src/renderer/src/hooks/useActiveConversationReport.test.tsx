// @vitest-environment happy-dom
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useActiveConversationReport } from "./useActiveConversationReport";

const originalModus = window.modus;

afterEach(() => {
  Object.defineProperty(window, "modus", { configurable: true, value: originalModus });
});

function installReport() {
  const reportActiveConversation = vi.fn(async () => undefined);
  Object.defineProperty(window, "modus", {
    configurable: true,
    value: { agent: { reportActiveConversation } },
  });
  return reportActiveConversation;
}

describe("useActiveConversationReport", () => {
  it("reports the current active conversation and each factual switch", () => {
    const report = installReport();
    const { rerender } = renderHook(
      ({ sessionId }: { sessionId: string | undefined }) => useActiveConversationReport(sessionId),
      { initialProps: { sessionId: "conversation-1" as string | undefined } },
    );

    expect(report).toHaveBeenCalledWith("conversation-1");
    rerender({ sessionId: "conversation-2" });
    expect(report).toHaveBeenLastCalledWith("conversation-2");
    expect(report).toHaveBeenCalledTimes(2);
  });

  it("does not report an absent or unchanged conversation", () => {
    const report = installReport();
    const { rerender } = renderHook(
      ({ sessionId }: { sessionId: string | undefined }) => useActiveConversationReport(sessionId),
      { initialProps: { sessionId: undefined as string | undefined } },
    );

    rerender({ sessionId: undefined });
    expect(report).not.toHaveBeenCalled();
    rerender({ sessionId: "conversation-1" });
    expect(report).toHaveBeenCalledTimes(1);
    rerender({ sessionId: "conversation-1" });
    expect(report).toHaveBeenCalledTimes(1);
  });
});
