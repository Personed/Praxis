import type { IpcMain } from "electron";
import { CHATS_WORKSPACE_ID } from "../../shared/contracts";
import { scheduleCodeGraphAutoSync } from "../fast-codebase/codegraph-auto-sync";
import { getWorkspace } from "../workspace/workspace-store";
import { IPC_CHANNELS } from "./channels";
import { parseIpcInput, workspaceSelectSchema } from "./schemas";
import type { TrustedSenderEvent } from "./trusted-sender";
import { clearSenderWorkspaceSelection, setSelectedWorkspace } from "./workspace-selection";

type SenderGuard = (event: TrustedSenderEvent) => void;
type IpcMainLike = Pick<IpcMain, "handle">;

/**
 * `project-memory:*` is served by the Rust `@modus/project-memory` plugin. This sidecar
 * `workspace:select` handler is the temporary shadow the renderer calls after the Rust
 * select: it still feeds the legacy selection map read by harness IPC and warms CodeGraph.
 */
export function registerWorkspaceSelectIpcHandler(
  ipcMain: IpcMainLike,
  assertTrustedSender: SenderGuard,
  workspaceExists: (workspaceId: string) => boolean = (workspaceId) =>
    Boolean(getWorkspace(workspaceId)),
): void {
  const destroyListeners = new WeakSet<object>();
  const registerSenderTeardown = (event: TrustedSenderEvent) => {
    const sender = event.sender as
      | (object & { once?: (name: "destroyed", callback: () => void) => void })
      | undefined;
    if (!sender || destroyListeners.has(sender) || !sender.once) return;
    destroyListeners.add(sender);
    sender.once("destroyed", () => clearSenderWorkspaceSelection(sender));
  };

  ipcMain.handle(IPC_CHANNELS.workspaceSelect, ((event: TrustedSenderEvent, input?: unknown) => {
    assertTrustedSender(event);
    const parsed = parseIpcInput(workspaceSelectSchema, input, IPC_CHANNELS.workspaceSelect);
    const workspaceId = parsed.workspaceId === CHATS_WORKSPACE_ID ? undefined : parsed.workspaceId;
    if (workspaceId && !workspaceExists(workspaceId)) throw new Error("Workspace not found.");
    if (event.sender) {
      registerSenderTeardown(event);
      setSelectedWorkspace(event.sender, workspaceId);
    }
    // Keep CodeGraph binary index warm in the background (non-blocking).
    // Project Model still persists hits when fast_codebase / discoveries produce them.
    if (workspaceId) {
      scheduleCodeGraphAutoSync({ workspaceId, reason: "workspace_select" });
    }
  }) as never);
}
