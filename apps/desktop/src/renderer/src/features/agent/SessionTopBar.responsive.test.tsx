// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionInfo, WorkspaceInfo } from "../../../../shared/contracts";
import type { WidthTier } from "../../lib/useWidthTier";
import { HeaderActions } from "./SessionHeaderActions";
import { SessionTitlePopover } from "./SessionTitlePopover";

afterEach(() => {
  cleanup();
});

const SESSION: AgentSessionInfo = {
  id: "s-1",
  workspaceId: "ws-1",
  title: "Refactor the billing webhook retry loop",
  cwd: "/repo",
  status: "idle",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const WORKSPACE: WorkspaceInfo = {
  id: "ws-1",
  rootPath: "/repo",
  displayName: "modus-desktop",
  isGitRepository: true,
  lastOpenedAt: "2026-01-01T00:00:00.000Z",
  pinned: false,
};

function renderBar(tier: WidthTier, inspectorOpen = false) {
  const onToggleInspector = vi.fn();
  render(
    <div>
      <SessionTitlePopover
        branch="main"
        contextUsage={undefined}
        modelId="m"
        models={[]}
        session={SESSION}
        tier={tier}
        workspace={WORKSPACE}
      />
      <HeaderActions
        inspectorOpen={inspectorOpen}
        onToggleInspector={onToggleInspector}
        tier={tier}
      />
    </div>,
  );
  return { onToggleInspector };
}

const TIERS: WidthTier[] = ["lg", "md", "sm"];

function expectNoChecklistControl() {
  expect(screen.queryByRole("button", { name: /task checklist|to-dos/i })).toBeNull();
  expect(screen.queryByRole("menuitemcheckbox", { name: /task checklist/i })).toBeNull();
  expect(screen.queryByRole("button", { name: "Session actions" })).toBeNull();
}

describe("1:1 session top bar responsive (L3c)", () => {
  it("exposes direct tools only when the header has space", async () => {
    const user = userEvent.setup();
    const onSelectTool = vi.fn();
    const props = {
      inspectorOpen: true,
      activeTool: "plan",
      onSelectTool,
      onToggleInspector: vi.fn(),
    };
    const { rerender } = render(<HeaderActions {...props} tier="lg" />);
    expect(screen.getByRole("button", { name: "Plan" }).getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Terminal" }));
    expect(onSelectTool).toHaveBeenCalledWith("terminal");
    rerender(<HeaderActions {...props} tier="sm" />);
    expect(screen.queryByRole("button", { name: "Terminal" })).toBeNull();
    expect(screen.getByRole("button", { name: "Hide right sidebar" })).toBeTruthy();
  });

  it("lg: truncated title with a tooltip and the sidebar icon button", () => {
    renderBar("lg");
    const title = screen.getByTestId("session-title-trigger");
    expect(title.getAttribute("title")).toBe(SESSION.title);
    expect(title.className).toContain("max-w-72");
    expect(screen.getByTestId("session-title-text").classList.contains("truncate")).toBe(true);
    expect(screen.queryByRole("button", { name: "Environment" })).toBeNull();
    expect(screen.getByRole("button", { name: "Show right sidebar" })).toBeTruthy();
  });

  it("md: narrower title, project folded into the tooltip, sidebar toggle icon-only", () => {
    renderBar("md");
    const title = screen.getByTestId("session-title-trigger");
    expect(title.getAttribute("title")).toBe(`${SESSION.title} · modus-desktop`);
    expect(title.querySelector("svg")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show right sidebar" }).textContent).toBe("");
  });

  it("sm: the sidebar toggle stays a single icon button (no actions menu)", async () => {
    const user = userEvent.setup();
    const { onToggleInspector } = renderBar("sm", true);
    expect(screen.getByTestId("session-title-trigger").querySelector("svg")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Hide right sidebar" }));
    expect(onToggleInspector).toHaveBeenCalledTimes(1);
  });

  it.each(TIERS)("%s: no task checklist toggle in the top bar", (tier) => {
    renderBar(tier);
    expectNoChecklistControl();
    expect(document.querySelector(`[data-width-tier="${tier}"]`)).toBeTruthy();
  });
});

describe("1:1 session top bar Agent avatar", () => {
  const props = {
    branch: "main",
    contextUsage: undefined,
    modelId: "m",
    models: [],
    workspace: WORKSPACE,
  };

  it("draws the session's Agent avatar before the title, in its activity state", () => {
    render(
      <SessionTitlePopover
        {...props}
        activity={{ running: true, needsInput: false, unread: false, failed: false }}
        agent={
          {
            id: "agent-1",
            name: "Judas",
            avatarFace: "wink",
            avatarColor: "teal",
            avatarShape: "pentagon",
            avatarSeed: "face-wink-29",
          } as never
        }
        session={{ ...SESSION, agentId: "agent-1" }}
      />,
    );
    const trigger = screen.getByTestId("session-title-trigger");
    const avatar = within(trigger).getByTestId("agent-avatar");
    expect(avatar.dataset.face).toBe("wink");
    expect(avatar.dataset.color).toBe("teal");
    expect(avatar.dataset.shape).toBe("pentagon");
    expect(avatar.dataset.seed).toBe("face-wink-29");
    expect(avatar.dataset.size).toBe("20");
    expect(avatar.dataset.state).toBe("working");
    expect(avatar.getAttribute("aria-hidden")).toBe("true");
    expect(avatar.compareDocumentPosition(screen.getByTestId("session-title-text")) & 4).toBe(4);
  });

  it("falls back to the id-derived avatar when the profile is not loaded", () => {
    render(<SessionTitlePopover {...props} session={{ ...SESSION, agentId: "agent-2" }} />);
    const avatar = within(screen.getByTestId("session-title-trigger")).getByTestId("agent-avatar");
    expect(avatar.dataset.seed).toBe("agent-2");
    expect(avatar.dataset.state).toBe("idle");
  });

  it("has no avatar for a plain (non-Agent) session", () => {
    render(<SessionTitlePopover {...props} session={SESSION} />);
    expect(screen.queryByTestId("agent-avatar")).toBeNull();
  });
});
