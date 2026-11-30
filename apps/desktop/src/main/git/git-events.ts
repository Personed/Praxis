import { BrowserWindow } from "electron";
import type { GitChangeEvent } from "../../shared/contracts";
import { IPC_CHANNELS } from "../ipc/channels";

export function emitGitEvent(event: GitChangeEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC_CHANNELS.gitEvent, event);
    }
  }
}
