import { shell } from "electron";
import type { UpdateIpcService } from "../ipc/update-ipc";
import { releasePageUrl } from "./update-policy";
import { IDLE } from "./update-state-machine";

/**
 * IPC facade kept for the update:* engine channel surface. The real engine and
 * UI restore snapshots live in the Tauri shell; the ws-transport routes all
 * update:* channels to it, so this sidecar facade is an idle fallback.
 */
export function getUpdateService(): UpdateIpcService {
  return {
    getState: () => IDLE,
    install: async () => {},
    retry: async () => {},
    restartNow: async () => {},
    dismiss: () => {},
    openReleasePage: async () => {
      await shell.openExternal(releasePageUrl());
    },
  };
}
