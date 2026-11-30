import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { nextAutomationOccurrence } from "../../shared/automation-schedule";
import type { AutomationSchedule, UpdateAutomationInput } from "../../shared/automations";
import type { WorkspaceInfo } from "../../shared/contracts";
import { IPC_CHANNELS } from "../ipc/channels";
import {
  automationCreateSchema,
  automationRunNowSchema,
  automationStopSchema,
  automationUpdateSchema,
  parseIpcInput,
} from "../ipc/schemas";
import type { createAutomationService } from "./automation-service";

type AutomationService = ReturnType<typeof createAutomationService>;

export function registerAutomationIpcHandlers(input: {
  ipcMain: Pick<IpcMain, "handle">;
  assertTrustedSender(event: IpcMainInvokeEvent): void;
  resolveWorkspace(id: string): WorkspaceInfo | undefined;
  service: AutomationService | (() => AutomationService);
}): void {
  const getService = () => (typeof input.service === "function" ? input.service() : input.service);
  const handle = (
    channel: string,
    operation: (event: IpcMainInvokeEvent, payload?: unknown) => unknown,
  ) =>
    input.ipcMain.handle(channel, async (event, payload) => {
      input.assertTrustedSender(event);
      return await operation(event, payload);
    });

  handle(IPC_CHANNELS.automationCreate, async (_event, payload) => {
    const parsed = parseIpcInput(automationCreateSchema, payload, IPC_CHANNELS.automationCreate);
    const workspace = requireProject(input.resolveWorkspace(parsed.workspaceId));
    const { thinkingVariant, ...definition } = parsed;
    return getService().createDefinition({
      ...definition,
      ...(thinkingVariant !== undefined ? { thinkingVariant } : {}),
      cwd: workspace.rootPath,
      enabled: true,
    });
  });
  handle(IPC_CHANNELS.automationUpdate, async (_event, payload) => {
    const parsed = parseIpcInput(automationUpdateSchema, payload, IPC_CHANNELS.automationUpdate);
    const patch = Object.fromEntries(
      Object.entries(parsed.patch).filter(([, value]) => value !== undefined),
    ) as UpdateAutomationInput;
    if (patch.workspaceId !== undefined) {
      const workspace = requireProject(input.resolveWorkspace(patch.workspaceId));
      return getService().updateDefinition(parsed.id, parsed.revision, {
        ...patch,
        cwd: workspace.rootPath,
      });
    }
    return getService().updateDefinition(parsed.id, parsed.revision, patch);
  });
  handle(IPC_CHANNELS.automationNextOccurrence, (_event, payload) => {
    const { schedule, timeZone, after } = payload as {
      schedule: AutomationSchedule;
      timeZone: string;
      after: string;
    };
    return nextAutomationOccurrence(schedule, timeZone, after);
  });
  handle(IPC_CHANNELS.automationDefinitionsChanged, () => {
    getService().notifyDefinitionsChanged();
  });
  handle(IPC_CHANNELS.automationRunNow, (_event, payload) => {
    const { id } = parseIpcInput(automationRunNowSchema, payload, IPC_CHANNELS.automationRunNow);
    return getService().runNow(id);
  });
  handle(IPC_CHANNELS.automationStop, (_event, payload) => {
    const { executionId } = parseIpcInput(
      automationStopSchema,
      payload,
      IPC_CHANNELS.automationStop,
    );
    return getService().stopExecution(executionId);
  });
}

function requireProject(workspace: WorkspaceInfo | undefined): WorkspaceInfo {
  if (!workspace || workspace.inbox) {
    throw new Error("Automations require an available Project folder.");
  }
  return workspace;
}
