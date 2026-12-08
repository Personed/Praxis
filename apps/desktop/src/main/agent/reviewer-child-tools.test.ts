import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";

import { createReviewerSnapshotToolDefinitions } from "./reviewer-child-tools";

let dir: string | undefined;

function fixture() {
  dir = mkdtempSync(join(tmpdir(), "reviewer-tools-"));
  const snapshot = join(dir, "snapshot");
  const outside = join(dir, "outside");
  mkdirSync(snapshot, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(snapshot, "inside.txt"), "inside\n");
  writeFileSync(join(outside, "outside.txt"), "outside\n");
  const tools = Object.fromEntries(
    createReviewerSnapshotToolDefinitions(snapshot).map((tool) => [tool.name, tool]),
  );
  return { snapshot, outside, tools };
}

async function execute(
  tool: { execute: (...args: never[]) => Promise<AgentToolResult<unknown>> } | undefined,
  params: Record<string, unknown>,
): Promise<AgentToolResult<unknown>> {
  if (!tool) throw new Error("missing tool");
  const executeTool = tool.execute as (...args: unknown[]) => Promise<AgentToolResult<unknown>>;
  return executeTool("call", params, undefined, undefined, {});
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("reviewer snapshot-confined tools", () => {
  it("reads a file inside the canonical snapshot", async () => {
    const { tools } = fixture();
    const result = await execute(tools.read, { path: "inside.txt" });
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("inside"),
    });
  });

  it.each([
    ["read", { path: "../outside/outside.txt" }],
    ["read", { path: "/etc/passwd" }],
    ["ls", { path: "../outside" }],
    ["find", { path: "../outside", pattern: "*.txt" }],
    ["grep", { path: "../outside", pattern: "outside" }],
  ])("fails closed for %s outside the snapshot", async (name, params) => {
    const { tools } = fixture();
    await expect(execute(tools[name], params)).rejects.toThrow(/confined|Path not found/);
  });

  it("does not follow a snapshot symlink to a file outside the snapshot", async () => {
    const { snapshot, outside, tools } = fixture();
    symlinkSync(join(outside, "outside.txt"), join(snapshot, "escape.txt"));
    await expect(execute(tools.read, { path: "escape.txt" })).rejects.toThrow(
      /confined|outside the canonical snapshot/,
    );
  });

  it("greps files inside the snapshot without exposing outside content", async () => {
    const { tools } = fixture();
    const result = await execute(tools.grep, { pattern: "inside" });
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("inside.txt"),
    });
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.not.stringContaining("outside"),
    });
  });

  it("finds files inside the snapshot through the confined glob implementation", async () => {
    const { tools } = fixture();
    const result = await execute(tools.find, { pattern: "*.txt" });
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("inside.txt"),
    });
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.not.stringContaining("outside.txt"),
    });
  });

  it("lists only entries from the snapshot root", async () => {
    const { tools } = fixture();
    const result = await execute(tools.ls, {});
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("inside.txt"),
    });
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.not.stringContaining("outside.txt"),
    });
  });
});
