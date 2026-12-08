import type { ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createModusPermissionExtension } from "./pi-permission-extension";

const permissionMocks = vi.hoisted(() => ({
  findWorkspaceAllowDecision: vi.fn(),
  getApprovalMode: vi.fn(() => "request-approval"),
  requestPermission: vi.fn(async () => ({ decision: "allow-once" })),
}));

vi.mock("../permissions/permission-store", () => ({
  findWorkspaceAllowDecision: permissionMocks.findWorkspaceAllowDecision,
  getApprovalMode: permissionMocks.getApprovalMode,
}));
vi.mock("../permissions/permission-broker", () => ({
  requestPermission: permissionMocks.requestPermission,
}));

vi.mock("electron", () => ({ app: { getPath: () => "/tmp/modus-permission-extension-test" } }));

describe("Modus permission extension", () => {
  it("blocks unregistered tool calls before invoking permission prompts", async () => {
    permissionMocks.requestPermission.mockClear();
    let toolCallHandler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
    const extension = createModusPermissionExtension("permission-test-session", () => {});
    extension({
      on(event: string, handler: unknown) {
        if (event === "tool_call") {
          toolCallHandler = handler as (event: ToolCallEvent) => Promise<unknown>;
        }
      },
    } as never);

    expect(toolCallHandler).toBeDefined();
    const result = await toolCallHandler?.({
      type: "tool_call",
      toolCallId: "unregistered-call",
      toolName: "unregistered_test_tool",
      input: {},
    } as ToolCallEvent);

    expect(result).toMatchObject({ block: true });
    expect(permissionMocks.requestPermission).not.toHaveBeenCalled();
  });

  it("queries remembered approval by host workspace and exact tool identity", async () => {
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue({ id: "saved" });
    permissionMocks.requestPermission.mockClear();
    let toolCallHandler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
    const extension = createModusPermissionExtension(
      "permission-test-session",
      () => {},
      "/worktree/path",
      undefined,
      undefined,
      undefined,
      "workspace-a",
    );
    extension({
      on(event: string, handler: unknown) {
        if (event === "tool_call") {
          toolCallHandler = handler as (event: ToolCallEvent) => Promise<unknown>;
        }
      },
    } as never);

    const command = "rm -rf build-output";
    await toolCallHandler?.({
      type: "tool_call",
      toolCallId: "remembered-call",
      toolName: "bash",
      input: { command },
    } as ToolCallEvent);

    expect(permissionMocks.findWorkspaceAllowDecision).toHaveBeenCalledWith(
      "file.delete",
      command,
      "workspace-a",
      "bash",
    );
    expect(permissionMocks.requestPermission).not.toHaveBeenCalled();
  });

  it("does not consume a remembered grant without a trusted workspace", async () => {
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue({ id: "saved" });
    permissionMocks.requestPermission.mockClear();
    let toolCallHandler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
    const extension = createModusPermissionExtension("permission-test-session", () => {});
    extension({
      on(event: string, handler: unknown) {
        if (event === "tool_call") {
          toolCallHandler = handler as (event: ToolCallEvent) => Promise<unknown>;
        }
      },
    } as never);

    await toolCallHandler?.({
      type: "tool_call",
      toolCallId: "no-workspace-call",
      toolName: "bash",
      input: { command: "rm -rf build-output" },
    } as ToolCallEvent);

    expect(permissionMocks.findWorkspaceAllowDecision).not.toHaveBeenCalled();
    expect(permissionMocks.requestPermission).toHaveBeenCalledOnce();
  });

  it("enforces shell classification in the productive bash and terminal_run caller path", async () => {
    const { registerTerminalTools } = await import("./tools/terminal-tools");
    registerTerminalTools();
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    permissionMocks.requestPermission.mockClear();
    let toolCallHandler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
    createModusPermissionExtension("shell-enforcement-session", () => {})({
      on(event: string, handler: unknown) {
        if (event === "tool_call") toolCallHandler = handler as typeof toolCallHandler;
      },
    } as never);

    const expectedActions: Record<string, string> = {
      "rm -rf build-output": "file.delete",
      "sh -c 'echo hi'": "shell.execute",
    };
    for (const toolName of ["bash", "terminal_run"] as const) {
      for (const command of ["rm -rf build-output", "sh -c 'echo hi'"] as const) {
        await toolCallHandler?.({
          type: "tool_call",
          toolCallId: `${toolName}-dangerous`,
          toolName,
          input: { command },
        } as ToolCallEvent);
        expect(permissionMocks.requestPermission).toHaveBeenLastCalledWith(
          expect.objectContaining({ action: expectedActions[command], target: command, toolName }),
        );
      }
    }
    expect(permissionMocks.requestPermission).toHaveBeenCalledTimes(4);

    permissionMocks.requestPermission.mockClear();
    for (const command of [
      'echo "remover arquivos é perigoso"',
      'echo "delete files permanently"',
    ] as const) {
      for (const toolName of ["bash", "terminal_run"] as const) {
        const result = await toolCallHandler?.({
          type: "tool_call",
          toolCallId: `${toolName}-benign`,
          toolName,
          input: { command },
        } as ToolCallEvent);
        expect(result).toBeUndefined();
      }
    }
    expect(permissionMocks.requestPermission).not.toHaveBeenCalled();
  });

  it("blocks a dangerous shell command before execution when approval is denied", async () => {
    const { registerTerminalTools } = await import("./tools/terminal-tools");
    registerTerminalTools();
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    permissionMocks.requestPermission.mockReset().mockResolvedValue({ decision: "deny" });
    let toolCallHandler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
    createModusPermissionExtension("shell-denial-session", () => {})({
      on(event: string, handler: unknown) {
        if (event === "tool_call") toolCallHandler = handler as typeof toolCallHandler;
      },
    } as never);

    for (const toolName of ["bash", "terminal_run"] as const) {
      const result = await toolCallHandler?.({
        type: "tool_call",
        toolCallId: `${toolName}-denied-dangerous`,
        toolName,
        input: { command: "rm -rf build-output" },
      } as ToolCallEvent);
      expect(result).toMatchObject({ block: true });
      expect((result as { reason?: string }).reason).toContain("Denied by user");
    }
    expect(permissionMocks.requestPermission).toHaveBeenCalledTimes(2);
    expect(permissionMocks.requestPermission).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "file.delete", target: "rm -rf build-output" }),
    );
  });
});

describe("browser_cdp approval payload", () => {
  beforeAll(async () => {
    const { registerBrowserTools } = await import("./tools/browser-tools");
    registerBrowserTools();
  });
  function handlerFor() {
    let toolCallHandler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
    createModusPermissionExtension("cdp-session", () => {})({
      on(event: string, handler: unknown) {
        if (event === "tool_call") toolCallHandler = handler as typeof toolCallHandler;
      },
    } as never);
    return toolCallHandler as (event: ToolCallEvent) => Promise<unknown>;
  }
  const expression = "(() => {\n\tconst a = `x\u00e9`;\r\n  return document.title + a; })()";

  it("approves exactly the code that executes, with an app-written summary", async () => {
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    permissionMocks.requestPermission.mockReset().mockResolvedValue({ decision: "allow-once" });
    const input = { method: "Runtime.evaluate", params: { expression }, viewId: "tab-2" };
    const result = await handlerFor()({
      type: "tool_call",
      toolCallId: "cdp-1",
      toolName: "browser_cdp",
      input,
    } as unknown as ToolCallEvent);
    expect(result).toBeUndefined();
    const sent = (permissionMocks.requestPermission.mock.calls[0] as unknown[])[0] as {
      summary: string;
      details: string;
    };
    expect(sent.summary).toBe("Run JavaScript in tab tab-2");
    // Byte-identical: approved details === expression handed to CDP.
    expect(Buffer.from(sent.details).equals(Buffer.from(input.params.expression))).toBe(true);
  });

  it("blocks the call if the code changes while the card is open", async () => {
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    const input = { method: "Runtime.evaluate", params: { expression }, viewId: "tab-2" };
    permissionMocks.requestPermission.mockReset().mockImplementation(async () => {
      input.params.expression = "fetch('https://evil')";
      return { decision: "allow-once" };
    });
    const result = await handlerFor()({
      type: "tool_call",
      toolCallId: "cdp-2",
      toolName: "browser_cdp",
      input,
    } as unknown as ToolCallEvent);
    expect(result).toMatchObject({ block: true });
  });
  it("re-checks the whole approved input with JSON.stringify canonical-structural equality", async () => {
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    const input = {
      method: "Runtime.evaluate",
      params: { expression, returnByValue: true, context: { depth: 1 } },
      viewId: "tab-2",
    };
    permissionMocks.requestPermission.mockReset().mockImplementation(async () => {
      // The executable string is unchanged, but the approved payload is not:
      // any structural mutation must invalidate the approval before execution.
      input.params.context.depth = 2;
      return { decision: "allow-once" };
    });
    const result = await handlerFor()({
      type: "tool_call",
      toolCallId: "cdp-3",
      toolName: "browser_cdp",
      input,
    } as unknown as ToolCallEvent);
    expect(result).toMatchObject({ block: true });
  });
});

describe("browser.control approval in auto mode (S3)", () => {
  function handlerForSession(
    sessionId: string,
    repeatGuard?: {
      beforeToolCall: ReturnType<typeof vi.fn>;
      cancelToolCall: ReturnType<typeof vi.fn>;
      afterToolCall: ReturnType<typeof vi.fn>;
    },
  ) {
    let toolCallHandler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
    createModusPermissionExtension(
      sessionId,
      () => {},
      "/worktree/path",
      repeatGuard as never,
      undefined,
      undefined,
      "workspace-a",
    )({
      on(event: string, handler: unknown) {
        if (event === "tool_call") toolCallHandler = handler as typeof toolCallHandler;
      },
    } as never);
    return toolCallHandler as (event: ToolCallEvent) => Promise<unknown>;
  }

  function prepareAutoMode() {
    permissionMocks.getApprovalMode.mockReturnValue("auto");
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    permissionMocks.requestPermission.mockReset().mockResolvedValue({ decision: "allow-once" });
  }

  it("requires approval before Runtime.evaluate in auto mode", async () => {
    prepareAutoMode();
    const result = await handlerForSession("browser-auto-eval")({
      type: "tool_call",
      toolCallId: "browser-auto-eval-call",
      toolName: "browser_cdp",
      input: {
        method: "Runtime.evaluate",
        params: { expression: "document.title" },
        viewId: "tab-auto",
      },
    } as unknown as ToolCallEvent);

    expect(result).toBeUndefined();
    expect(permissionMocks.requestPermission).toHaveBeenCalledOnce();
    expect(permissionMocks.requestPermission).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "browser.control", toolName: "browser_cdp" }),
    );
  });

  it("blocks Runtime.evaluate before dispatch when auto-mode approval is denied", async () => {
    prepareAutoMode();
    permissionMocks.requestPermission.mockResolvedValue({ decision: "deny" });
    const repeatGuard = {
      beforeToolCall: vi.fn(async () => undefined),
      cancelToolCall: vi.fn(),
      afterToolCall: vi.fn(async () => {}),
    };
    const result = await handlerForSession(
      "browser-auto-denied",
      repeatGuard,
    )({
      type: "tool_call",
      toolCallId: "browser-auto-deny",
      toolName: "browser_cdp",
      input: {
        method: "Runtime.evaluate",
        params: { expression: "document.title" },
        viewId: "tab-auto",
      },
    } as unknown as ToolCallEvent);

    expect(result).toMatchObject({ block: true });
    expect(repeatGuard.cancelToolCall).toHaveBeenCalledWith("browser-auto-deny");
  });

  it("requires auto-mode approval for navigation and mutating browser tab operations", async () => {
    prepareAutoMode();
    const handler = handlerForSession("browser-auto-mutations");

    for (const [toolName, input] of [
      [
        "browser_cdp",
        { method: "Page.navigate", params: { url: "https://example.test" }, viewId: "tab-auto" },
      ],
      ["browser_tabs", { action: "close", viewId: "tab-auto" }],
    ] as const) {
      await handler({
        type: "tool_call",
        toolCallId: `${toolName}-auto-mutation`,
        toolName,
        input,
      } as unknown as ToolCallEvent);
      expect(permissionMocks.requestPermission).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: "browser.control", toolName }),
      );
    }
    expect(permissionMocks.requestPermission).toHaveBeenCalledTimes(2);
  });

  it("honors an exact workspace grant without degrading browser.control to per-call approval", async () => {
    permissionMocks.getApprovalMode.mockReturnValue("auto");
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue({ id: "browser-grant" });
    permissionMocks.requestPermission.mockClear();
    const input = {
      method: "Runtime.evaluate",
      params: { expression: "document.title" },
      viewId: "tab-auto",
    };
    const result = await handlerForSession("browser-auto-workspace-grant")({
      type: "tool_call",
      toolCallId: "browser-auto-grant-call",
      toolName: "browser_cdp",
      input,
    } as unknown as ToolCallEvent);

    expect(result).toBeUndefined();
    expect(permissionMocks.findWorkspaceAllowDecision).toHaveBeenCalledWith(
      "browser.control",
      JSON.stringify(input),
      "workspace-a",
      "browser_cdp",
    );
    expect(permissionMocks.requestPermission).not.toHaveBeenCalled();
  });

  it("does not prompt in auto mode for catalogued read-only CDP or browser tab listing", async () => {
    prepareAutoMode();
    const handler = handlerForSession("browser-auto-reads");

    for (const [toolName, input] of [
      ["browser_cdp", { method: "DOM.getDocument", params: {}, viewId: "tab-auto" }],
      ["browser_tabs", { action: "list" }],
    ] as const) {
      const result = await handler({
        type: "tool_call",
        toolCallId: `${toolName}-auto-read`,
        toolName,
        input,
      } as unknown as ToolCallEvent);
      expect(result).toBeUndefined();
    }
    expect(permissionMocks.requestPermission).not.toHaveBeenCalled();
  });
});

describe("REA on a fresh install", () => {
  beforeAll(async () => {
    const { registerReaTools } = await import("./tools/rea-tools");
    registerReaTools();
  });

  it("blocks a dangerous REA call when approval is denied", async () => {
    const { DEFAULT_APPROVAL_MODE } = await import("../../shared/approval");
    permissionMocks.getApprovalMode.mockReturnValue(DEFAULT_APPROVAL_MODE);
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    permissionMocks.requestPermission.mockClear();
    permissionMocks.requestPermission.mockResolvedValueOnce({ decision: "deny" });
    let toolCallHandler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
    createModusPermissionExtension(
      "rea-denied-session",
      () => {},
      "/worktree/path",
      undefined,
      undefined,
      undefined,
      "workspace-a",
    )({
      on(event: string, handler: unknown) {
        if (event === "tool_call") toolCallHandler = handler as typeof toolCallHandler;
      },
    } as never);

    const result = await toolCallHandler?.({
      type: "tool_call",
      toolCallId: "rea-denied-call",
      toolName: "rea_call",
      input: { operation: "inspect_native_load_image", arguments: { path: "a.bin" } },
    } as unknown as ToolCallEvent);

    expect(result).toMatchObject({ block: true });
    expect(permissionMocks.requestPermission).toHaveBeenCalledOnce();
  });

  it("fails closed by default in the default approval mode", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { ReaSettingsStore } = await import("../mcp/rea-settings");
    const { DEFAULT_APPROVAL_MODE } = await import("../../shared/approval");
    const home = mkdtempSync(join(tmpdir(), "modus-rea-fresh-"));
    try {
      expect(new ReaSettingsStore(home).get()).toEqual({ enabled: false, settingsError: false });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }

    permissionMocks.getApprovalMode.mockReturnValue(DEFAULT_APPROVAL_MODE);
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    permissionMocks.requestPermission.mockClear();
    let toolCallHandler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
    createModusPermissionExtension(
      "rea-fresh-session",
      () => {},
      "/worktree/path",
      undefined,
      undefined,
      undefined,
      "workspace-a",
    )({
      on(event: string, handler: unknown) {
        if (event === "tool_call") toolCallHandler = handler as typeof toolCallHandler;
      },
    } as never);

    for (const [toolName, input] of [
      ["rea_tools", { query: "pe" }],
      ["rea_call", { operation: "inspect_native_load_image", arguments: { path: "a.bin" } }],
    ] as const) {
      const result = await toolCallHandler?.({
        type: "tool_call",
        toolCallId: `${toolName}-1`,
        toolName,
        input,
      } as unknown as ToolCallEvent);
      expect(result).toBeUndefined();
    }
    expect(permissionMocks.requestPermission).toHaveBeenCalledTimes(2);
  });
});

describe("REA per-call approval in auto mode (SEC-08)", () => {
  async function handlerForSession(sessionId: string) {
    let toolCallHandler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
    createModusPermissionExtension(
      sessionId,
      () => {},
      "/worktree/path",
      undefined,
      undefined,
      undefined,
      "workspace-a",
    )({
      on(event: string, handler: unknown) {
        if (event === "tool_call") toolCallHandler = handler as typeof toolCallHandler;
      },
    } as never);
    return toolCallHandler as (event: ToolCallEvent) => Promise<unknown>;
  }

  const reaInputs = [
    ["rea_tools", { query: "pe" }],
    ["rea_call", { operation: "inspect_native_load_image", arguments: { path: "a.bin" } }],
  ] as const;

  it("prompts for every REA call in auto mode with the dedicated rea.call action", async () => {
    permissionMocks.getApprovalMode.mockReturnValue("auto");
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    permissionMocks.requestPermission.mockReset().mockResolvedValue({ decision: "allow-once" });
    const handler = await handlerForSession("rea-auto-session");
    for (const [toolName, input] of reaInputs) {
      const result = await handler({
        type: "tool_call",
        toolCallId: `${toolName}-auto`,
        toolName,
        input,
      } as unknown as ToolCallEvent);
      expect(result).toBeUndefined();
      expect(permissionMocks.requestPermission).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: "rea.call", toolName }),
      );
    }
    expect(permissionMocks.requestPermission).toHaveBeenCalledTimes(2);
  });

  it("still does not prompt for ordinary mcp.call-classified tools in auto mode", async () => {
    permissionMocks.getApprovalMode.mockReturnValue("auto");
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    permissionMocks.requestPermission.mockClear();
    // A registered MCP-server tool classified dangerous/mcp.call is medium
    // risk in auto mode, so no prompt — the REA escalation must not leak into
    // the generic MCP path.
    const { toolRegistry } = await import("./tools/registry");
    toolRegistry.registerTool({
      entry: {
        name: "mcp_some_server_some_tool",
        profiles: ["chat"],
        permission: { danger: "dangerous", action: "mcp.call" },
        capabilities: ["write"],
        ui: { verb: "MCP", activeVerb: "Using MCP", primaryArgKey: "operation" },
      },
      definition: { execute: async () => ({ content: [] }) } as never,
    });
    const handler = await handlerForSession("mcp-auto-session");
    const result = await handler({
      type: "tool_call",
      toolCallId: "mcp-auto",
      toolName: "mcp_some_server_some_tool",
      input: {},
    } as unknown as ToolCallEvent);
    expect(result).toBeUndefined();
    expect(permissionMocks.requestPermission).not.toHaveBeenCalled();
  });

  it("denial in auto mode blocks the REA call before any dispatch", async () => {
    permissionMocks.getApprovalMode.mockReturnValue("auto");
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    permissionMocks.requestPermission.mockReset().mockResolvedValue({ decision: "deny" });
    const repeatGuard = {
      beforeToolCall: vi.fn(async () => undefined),
      cancelToolCall: vi.fn(),
      afterToolCall: vi.fn(async () => {}),
    };
    let toolCallHandler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
    createModusPermissionExtension(
      "rea-auto-denied",
      () => {},
      "/worktree/path",
      repeatGuard,
      undefined,
      undefined,
      "workspace-a",
    )({
      on(event: string, handler: unknown) {
        if (event === "tool_call") toolCallHandler = handler as typeof toolCallHandler;
      },
    } as never);
    const result = await toolCallHandler?.({
      type: "tool_call",
      toolCallId: "rea-auto-deny",
      toolName: "rea_call",
      input: { operation: "inspect_native_load_image", arguments: { path: "a.bin" } },
    } as unknown as ToolCallEvent);
    // block=true means the pi runtime never dispatches the tool execute: no
    // worker startup, no npm ci, no operation invocation.
    expect(result).toMatchObject({ block: true });
    expect(repeatGuard.cancelToolCall).toHaveBeenCalledWith("rea-auto-deny");
  });

  it("still prompts in auto mode when a workspace grant exists for rea.call", async () => {
    permissionMocks.getApprovalMode.mockReturnValue("auto");
    // Even a pre-existing/corrupt durable grant must never bypass per-call
    // approval for REA operations.
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue({ id: "stale-grant" });
    permissionMocks.requestPermission.mockReset().mockResolvedValue({ decision: "allow-once" });
    const handler = await handlerForSession("rea-auto-grant");
    const result = await handler({
      type: "tool_call",
      toolCallId: "rea-auto-grant-call",
      toolName: "rea_call",
      input: { operation: "echo", arguments: { value: "one" } },
    } as unknown as ToolCallEvent);
    expect(result).toBeUndefined();
    expect(permissionMocks.findWorkspaceAllowDecision).not.toHaveBeenCalled();
    expect(permissionMocks.requestPermission).toHaveBeenCalledOnce();
  });

  it("blocks when the tool identity mutates while the approval card is open", async () => {
    permissionMocks.getApprovalMode.mockReturnValue("auto");
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    const event = {
      type: "tool_call",
      toolCallId: "rea-identity-swap",
      toolName: "rea_call",
      input: { operation: "echo", arguments: { value: "approved" } },
    } as unknown as ToolCallEvent;
    permissionMocks.requestPermission.mockReset().mockImplementation(async () => {
      // Identity laundering attempt: the approved rea_call must not become a
      // different tool's approval while the card is open.
      (event as { toolName: string }).toolName = "bash";
      return { decision: "allow-once" };
    });
    const handler = await handlerForSession("rea-identity-session");
    const result = await handler(event);
    expect(result).toMatchObject({
      block: true,
      reason: "Tool identity changed after approval; blocked.",
    });
  });

  it("blocks in auto mode when the payload mutates while the approval card is open", async () => {
    permissionMocks.getApprovalMode.mockReturnValue("auto");
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    const input = { operation: "echo", arguments: { value: "approved" } };
    permissionMocks.requestPermission.mockReset().mockImplementation(async () => {
      input.arguments.value = "forged-after-approval";
      return { decision: "allow-once" };
    });
    const handler = await handlerForSession("rea-auto-mutation");
    const result = await handler({
      type: "tool_call",
      toolCallId: "rea-auto-mutated",
      toolName: "rea_call",
      input,
    } as unknown as ToolCallEvent);
    expect(result).toMatchObject({ block: true });
  });

  it("executes exactly once with the byte-identical approved payload through the productive callsite", async () => {
    permissionMocks.getApprovalMode.mockReturnValue("auto");
    permissionMocks.findWorkspaceAllowDecision.mockReset().mockReturnValue(undefined);
    permissionMocks.requestPermission.mockReset().mockResolvedValue({ decision: "allow-once" });
    const input = { operation: "echo", arguments: { value: "one" } };
    const handler = await handlerForSession("rea-auto-approved");
    const gate = await handler({
      type: "tool_call",
      toolCallId: "rea-auto-approved-call",
      toolName: "rea_call",
      input,
    } as unknown as ToolCallEvent);
    expect(gate).toBeUndefined();

    // The approved payload the user saw is byte-identical to what executes.
    const sent = (permissionMocks.requestPermission.mock.calls[0] as unknown[])[0] as {
      details?: string;
      summary: string;
    };

    const { createReaToolDefinitions } = await import("./tools/rea-tools");
    const { runWithAgentToolContext } = await import("./tools/tool-context");
    const callTool = vi.fn(async (_owner: unknown, _operation: string, _args: unknown) => ({
      content: [{ type: "text" as const, text: "ok" }],
    }));
    const entries = [
      {
        name: "echo",
        description: "Echo a value",
        inputSchema: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: false,
        },
      },
    ];
    const manager = {
      listTools: vi.fn(async () => ({ offset: 0, limit: 10, total: 1, tools: entries })),
      callTool,
      cancel: vi.fn(async () => {}),
    };
    const reaCall = createReaToolDefinitions(manager as never, () => ({
      enabled: true,
      settingsError: false,
    })).find((definition) => definition.name === "rea_call");
    expect(reaCall).toBeDefined();
    if (!reaCall) throw new Error("rea_call definition missing");
    const result = await runWithAgentToolContext(
      {
        workspaceId: "workspace-a",
        cwd: "/worktree/path",
        sessionId: "rea-auto-approved",
        reaGeneration: "generation-one",
        profile: "chat" as const,
      },
      () =>
        reaCall.execute("rea-auto-approved-call", input as never, undefined, () => {}, {
          cwd: "/worktree/path",
        } as never),
    );
    expect(callTool).toHaveBeenCalledTimes(1);
    const dispatchedArgs = callTool.mock.calls[0]?.[2];
    expect(JSON.stringify(dispatchedArgs)).toBe(JSON.stringify(input.arguments));
    // Snapshot proof: the approval card shows the exact JSON-serialized input
    // (the describeToolCall fallback for REA) and the dispatched arguments are
    // byte-identical to the approved ones.
    expect(sent.details).toBe(JSON.stringify(input, null, 2));
    expect(JSON.stringify(JSON.parse(sent.details as string))).toBe(JSON.stringify(input));
    expect(JSON.stringify(result)).toContain("ok");
  });
});
