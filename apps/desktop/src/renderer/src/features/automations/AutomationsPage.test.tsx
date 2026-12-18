// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AutomationDefinition, AutomationExecution } from "../../../../shared/automations";
import type { AgentInfo, ModelInfo, WorkspaceInfo } from "../../../../shared/contracts";
import { AutomationsPage, automationErrorMessage } from "./AutomationsPage";

afterEach(cleanup);

const project = {
  id: "project-1",
  rootPath: "/project/one",
  displayName: "Dayz",
  isGitRepository: true,
  lastOpenedAt: "2026-10-18T12:00:00.000Z",
  pinned: false,
} satisfies WorkspaceInfo;

const model = {
  id: "openai/gpt-6.1-sol",
  provider: "openai",
  providerName: "OpenAI",
  name: "GPT-6.1 Sol",
  available: true,
  enabled: true,
  configured: true,
  source: "builtin",
  supportsThinking: true,
  thinkingLevel: "minimal",
  thinkingLevels: ["minimal", "high"],
} satisfies ModelInfo;

function definition(overrides: Partial<AutomationDefinition> = {}): AutomationDefinition {
  return {
    id: "automation-1",
    revision: 1,
    name: "Daily summary",
    instruction: "Summarize project changes.",
    schedule: { kind: "daily", localTime: "09:00" },
    timeZone: "America/Sao_Paulo",
    nextOccurrenceAt: "2026-10-19T12:00:00.000Z",
    workspaceId: project.id,
    cwd: project.rootPath,
    agentId: null,
    providerId: model.provider,
    modelId: model.id,
    thinkingLevel: "minimal",
    enabled: true,
    createdAt: "2026-10-18T12:00:00.000Z",
    updatedAt: "2026-10-18T12:00:00.000Z",
    ...overrides,
  };
}

function execution(overrides: Partial<AutomationExecution> = {}): AutomationExecution {
  return {
    id: "execution-1",
    automationId: "automation-1",
    automationRevision: 1,
    triggerKey: "manual:execution-1",
    triggerKind: "manual",
    scheduledFor: null,
    config: {
      name: "Daily summary",
      instruction: "Summarize project changes.",
      schedule: { kind: "daily", localTime: "09:00" },
      timeZone: "America/Sao_Paulo",
      workspaceId: project.id,
      cwd: project.rootPath,
      agentId: null,
      providerId: model.provider,
      modelId: model.id,
      thinkingLevel: "minimal",
    },
    status: "completed",
    sessionId: "session-result-1",
    runId: "run-1",
    createdAt: "2026-10-18T12:00:00.000Z",
    startedAt: "2026-10-18T12:00:00.000Z",
    completedAt: "2026-10-18T12:01:00.000Z",
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(definitions: AutomationDefinition[] = []) {
  const api = {
    list: vi.fn(async () => definitions),
    get: vi.fn(),
    history: vi.fn(async (_id: string, _limit: number) => [] as AutomationExecution[]),
    create: vi.fn(async (input) => definition({ ...input, id: "created-1" })),
    update: vi.fn(async ({ id }) => definition({ id })),
    setEnabled: vi.fn(async (id, enabled) => definition({ id, enabled })),
    delete: vi.fn(async () => undefined),
    runNow: vi.fn(async () => execution({ status: "claimed" })),
    stop: vi.fn(async () => undefined),
    onEvent: vi.fn(() => () => undefined),
  };
  const onOpenConversation = vi.fn();
  render(
    <AutomationsPage
      activeWorkspaceId={project.id}
      agents={[] as AgentInfo[]}
      api={api as never}
      defaultModelId={model.id}
      models={[model]}
      onOpenConversation={onOpenConversation}
      workspaces={[project]}
    />,
  );
  return { api, onOpenConversation };
}

describe("AutomationsPage", () => {
  it("shows the workspace, agent, local time and status with one shared zone", async () => {
    setup([definition()]);
    const item = await screen.findByRole("button", { name: /Daily summary/ });
    expect(item.textContent).toContain("09:00");
    expect(item.textContent).toMatch(/Dayz\s+\/\s+Praxis/);
    expect(item.textContent).toContain("Every day");
    expect(item.dataset.active).toBe("true");
    expect(screen.getByText("America/Sao_Paulo").closest("header")).not.toBeNull();
    fireEvent.click(item);
    await screen.findByText("Recent runs");
  });
  it("retains per-row zones and formats one-off instants in their own zone", async () => {
    setup([
      definition({ schedule: { kind: "once", at: "2026-10-19T12:00:00Z" } }),
      definition({
        id: "second",
        name: "Maintenance",
        timeZone: "UTC",
        enabled: false,
        schedule: { kind: "weekly", daysOfWeek: [1, 5], localTime: "17:30" },
      }),
    ]);
    const once = await screen.findByRole("button", { name: /Daily summary/ });
    expect(once.textContent).toContain("09:00");
    expect(once.textContent).toContain("America/Sao_Paulo");
    const weekly = screen.getByRole("button", { name: /Maintenance/ });
    expect(weekly.textContent).toContain("UTC");
    expect(weekly.textContent).toContain("Mon, Fri");
    expect(weekly.textContent).toContain("Paused");
  });

  it("creates from the minimal editor with a pinned user model and Project", async () => {
    const { api } = setup();
    await screen.findByText("No automations yet.");
    fireEvent.click(screen.getByRole("button", { name: /New automation/ }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Daily summary" } });
    fireEvent.change(screen.getByLabelText("What should Praxis do?"), {
      target: { value: "Summarize project changes." },
    });
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: project.id } });
    fireEvent.change(screen.getByLabelText("Model"), { target: { value: model.id } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Daily summary",
          instruction: "Summarize project changes.",
          workspaceId: project.id,
          modelId: model.id,
          providerId: model.provider,
          schedule: { kind: "daily", localTime: "09:00" },
        }),
      ),
    );
  });

  it("shows execution history and opens its linked conversation", async () => {
    const { api, onOpenConversation } = setup([definition()]);
    api.history.mockResolvedValue([execution()]);
    fireEvent.click(await screen.findByRole("button", { name: /Daily summary/ }));
    await screen.findByText("Recent runs");
    fireEvent.click(await screen.findByRole("button", { name: "Open conversation" }));
    expect(onOpenConversation).toHaveBeenCalledWith("session-result-1");
  });

  it("pauses and runs the selected automation from its detail screen", async () => {
    const { api } = setup([definition()]);
    fireEvent.click(await screen.findByRole("button", { name: /Daily summary/ }));
    await screen.findByText("Recent runs");

    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(api.setEnabled).toHaveBeenCalledWith("automation-1", false));
    fireEvent.click(screen.getByRole("button", { name: "Run now" }));
    await waitFor(() => expect(api.runNow).toHaveBeenCalledWith("automation-1"));
  });

  it("keeps history and Stop bound to the selected automation when history resolves out of order", async () => {
    const first = definition({ id: "automation-a", name: "Automation A" });
    const second = definition({ id: "automation-b", name: "Automation B" });
    const firstHistory = deferred<AutomationExecution[]>();
    const secondHistory = deferred<AutomationExecution[]>();
    const { api } = setup([first, second]);
    api.history.mockImplementation((id) =>
      id === first.id ? firstHistory.promise : secondHistory.promise,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Automation A/ }));
    await waitFor(() => expect(api.history).toHaveBeenCalledWith(first.id, 50));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(await screen.findByRole("button", { name: /Automation B/ }));
    await waitFor(() => expect(api.history).toHaveBeenCalledWith(second.id, 50));

    secondHistory.resolve([
      execution({
        id: "execution-b",
        automationId: second.id,
        status: "running",
        sessionId: "session-b",
      }),
    ]);
    await screen.findByRole("button", { name: "Stop" });
    firstHistory.resolve([
      execution({
        id: "execution-a",
        automationId: first.id,
        status: "running",
        sessionId: "session-a",
      }),
    ]);

    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));

    expect(screen.getByRole("heading", { name: "Automation B" })).toBeTruthy();
    expect(api.stop).toHaveBeenCalledWith("execution-b");
    expect(api.stop).not.toHaveBeenCalledWith("execution-a");
  });

  it("requires two clicks to delete an automation and calls api.delete only on the second click", async () => {
    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal("confirm", confirmSpy);
    try {
      const { api } = setup([definition()]);
      fireEvent.click(await screen.findByRole("button", { name: /Daily summary/ }));
      await screen.findByText("Recent runs");

      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
      expect(api.delete).not.toHaveBeenCalled();
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(
        screen.getByText("Delete this automation? Its execution history will remain."),
      ).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(api.delete).not.toHaveBeenCalled();
      expect(
        screen.queryByText("Delete this automation? Its execution history will remain."),
      ).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
      expect(api.delete).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Delete" }));

      await waitFor(() => expect(api.delete).toHaveBeenCalledWith("automation-1"));
      expect(api.delete).toHaveBeenCalledTimes(1);
      expect(confirmSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("maps the active-automation delete backend error through the translation catalog", () => {
    const backendMessage = "Stop this automation and wait for it to finish before deleting it.";
    expect(
      automationErrorMessage(new Error(backendMessage), (key) =>
        key === "automation.deleteActiveError" ? "Pare esta automação primeiro." : key,
      ),
    ).toBe("Pare esta automação primeiro.");
    expect(automationErrorMessage(new Error("other failure"), () => "unused")).toBe(
      "other failure",
    );
  });
});
