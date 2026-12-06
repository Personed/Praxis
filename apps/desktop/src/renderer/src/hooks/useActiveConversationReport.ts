import { useEffect } from "react";

/**
 * Reports the renderer's factual active conversation to the sidecar. Capture
 * owners dedupe it against their owning conversation; reporting never stops a
 * ReviewRun capture.
 */
export function useActiveConversationReport(activeSessionId: string | undefined): void {
  useEffect(() => {
    if (!activeSessionId) return;
    const report = window.modus?.agent.reportActiveConversation;
    if (!report) return;
    void report(activeSessionId).catch((error: unknown) => {
      console.error("Unable to report the active conversation transition.", error);
    });
  }, [activeSessionId]);
}
