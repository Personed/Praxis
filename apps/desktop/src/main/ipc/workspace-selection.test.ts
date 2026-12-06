import { describe, expect, it } from "vitest";
import {
  clearSelectedWorkspace,
  getSelectedWorkspace,
  isWorkspaceSelected,
  onWorkspaceSelection,
  setSelectedWorkspace,
} from "./workspace-selection";

describe("main-owned workspace selection", () => {
  it("isolates senders and clears a removed workspace from every sender", () => {
    const senderA = {};
    const senderB = {};
    setSelectedWorkspace(senderA, "workspace-a");
    setSelectedWorkspace(senderB, "workspace-b");

    expect(getSelectedWorkspace(senderA)).toBe("workspace-a");
    expect(getSelectedWorkspace(senderB)).toBe("workspace-b");

    clearSelectedWorkspace("workspace-a");
    expect(getSelectedWorkspace(senderA)).toBeUndefined();
    expect(getSelectedWorkspace(senderB)).toBe("workspace-b");
  });

  it("observes selections without changing existing sender semantics", () => {
    const sender = {};
    const observed: Array<string | undefined> = [];
    const unsubscribe = onWorkspaceSelection((workspaceId) => observed.push(workspaceId));

    setSelectedWorkspace(sender, "workspace-a");
    expect(isWorkspaceSelected("workspace-a")).toBe(true);
    expect(observed).toEqual(["workspace-a"]);
    expect(getSelectedWorkspace(sender)).toBe("workspace-a");

    unsubscribe();
    setSelectedWorkspace(sender, undefined);
    expect(isWorkspaceSelected("workspace-a")).toBe(false);
    expect(observed).toEqual(["workspace-a"]);
  });

  it("reports a selection that happened before observation", () => {
    const sender = {};
    setSelectedWorkspace(sender, "workspace-existing");
    expect(isWorkspaceSelected("workspace-existing")).toBe(true);
  });
});
