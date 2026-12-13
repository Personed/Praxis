import type { BrowserWindow as BrowserWindowType } from "electron";
import { IPC_CHANNELS } from "../ipc/channels";

export type ReviewHiddenOverlayReport = {
  controlId: string;
  active: boolean;
  overlayPresent: boolean;
  suppressed: boolean;
};

type Waiter = {
  controlId: string;
  active: boolean;
  resolve: (report: ReviewHiddenOverlayReport) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
};

const waiters = new Set<Waiter>();

function confirmed(report: ReviewHiddenOverlayReport): boolean {
  return report.active
    ? report.overlayPresent && report.suppressed
    : !report.overlayPresent && !report.suppressed;
}

export function recordReviewHiddenOverlayReport(report: ReviewHiddenOverlayReport): void {
  for (const waiter of [...waiters]) {
    if (waiter.controlId !== report.controlId || waiter.active !== report.active) continue;
    if (!confirmed(report)) continue;
    clearTimeout(waiter.timeout);
    waiters.delete(waiter);
    waiter.resolve(report);
  }
}

/** Commands the real renderer overlay used only for hidden-view scenario
 * induction and waits for the renderer's post-layout observation. The report is
 * not accepted as sufficient by itself: the caller still validates the capture
 * owner event for the same run/capture. */
export async function setReviewHiddenOverlayActive(input: {
  window: BrowserWindowType;
  controlId: string;
  active: boolean;
  timeoutMs?: number;
}): Promise<ReviewHiddenOverlayReport> {
  const timeoutMs = input.timeoutMs ?? 3_000;
  const observed = new Promise<ReviewHiddenOverlayReport>((resolve, reject) => {
    const timeout = setTimeout(() => {
      for (const waiter of [...waiters]) {
        if (waiter.timeout === timeout) waiters.delete(waiter);
      }
      reject(new Error("hidden-view overlay factual observation timed out"));
    }, timeoutMs);
    waiters.add({
      controlId: input.controlId,
      active: input.active,
      resolve,
      reject,
      timeout,
    });
  });
  input.window.webContents.send(IPC_CHANNELS.reviewHiddenOverlayControl, {
    controlId: input.controlId,
    active: input.active,
  });
  return await observed;
}
