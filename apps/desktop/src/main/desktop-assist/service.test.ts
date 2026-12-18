import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type DesktopBridge, helperSpec } from "./bridge";
import { DesktopAssist } from "./service";

function sample() {
  const session = randomUUID();
  const bridge = {
    list: vi.fn(async (i?: number) => (i ? ["Save", "Close"] : ["Editor — Private window"])),
    activate: vi.fn<DesktopBridge["activate"]>().mockResolvedValue({ kind: "activated" }),
    close: vi.fn(),
  };
  const start = vi.fn(() => bridge);
  const service = new DesktopAssist(start);
  const complete = vi.fn(
    async (_input: Parameters<Parameters<DesktopAssist["handle"]>[1]>[0]) => "2",
  );
  const run = (kind: string, args: Record<string, unknown> = {}) =>
    service.handle({ kind, session, ...args }, complete);
  const open = () => run("open", { language: "en" });
  const inspect = async () => {
    await open();
    return run("inspect", { index: 1 });
  };
  return { service, session, open, inspect, run, bridge, start, complete };
}
afterEach(() => vi.useRealTimers());
describe("desktop session boundary", () => {
  it("rejects forged inputs, out-of-order requests, stale sessions and replay", async () => {
    const { run, start, open, bridge, complete } = sample();
    await expect(run("open", { language: "en", command: "whoami" })).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
    await open();
    expect(await run("activate", { index: 1 })).toEqual({ kind: "expired" });
    expect(await run("inspect", { index: 2 })).toEqual({ kind: "changed" });
    await run("inspect", { index: 1 });
    await expect(run("activate", { index: 1, confirmed: true })).rejects.toThrow();
    await expect(run("activate", { index: "1" })).rejects.toThrow();
    expect(await run("activate", { index: 1, session: randomUUID() })).toEqual({ kind: "expired" });
    expect(bridge.activate).not.toHaveBeenCalled();
    expect(await run("activate", { index: 2 })).toEqual({ kind: "activated" });
    expect(await run("activate", { index: 2 })).toEqual({ kind: "expired" });
    expect(bridge.activate).toHaveBeenCalledExactlyOnceWith(2);
    expect(bridge.close).toHaveBeenCalledOnce();
    expect(complete).not.toHaveBeenCalled();
  });
  it("exposes only numbered control labels to an explicitly selected model", async () => {
    const { inspect, run, bridge, complete, service } = sample();
    await inspect();
    const match = () => run("suggest", { model: "chosen/model", query: "Finish" });
    expect(await match()).toEqual({ kind: "suggestion", index: 2 });
    const req = complete.mock.calls[0]?.[0];
    expect(req?.modelId).toBe("chosen/model");
    expect(JSON.parse(req?.prompt ?? "")).toEqual({
      request: "Finish",
      controls: [
        [1, "Save"],
        [2, "Close"],
      ],
    });
    for (const result of ["99", "1 and 2", "-1", "0", "2\nclick", "1.0"]) {
      complete.mockResolvedValueOnce(result);
      expect(await match()).toEqual({ kind: "suggestion", index: 0 });
    }
    complete.mockRejectedValueOnce(new Error("provider error"));
    expect(await match()).toEqual({ kind: "model-error" });
    expect(bridge.activate).not.toHaveBeenCalled();
    service.close();
    expect(req?.signal.aborted).toBe(true);
  });
  it("stops a pending model call and discards its late result", async () => {
    const { inspect, run, complete, bridge } = sample();
    await inspect();
    const pending = Promise.withResolvers<string>();
    complete.mockReturnValueOnce(pending.promise);
    const answer = run("suggest", { model: "a", query: "Save" });
    await run("close");
    pending.resolve("1");
    expect(await answer).toEqual({ kind: "expired" });
    expect(bridge.close).toHaveBeenCalledOnce();
    expect(bridge.activate).not.toHaveBeenCalled();
  });
  it("refuses concurrent invocations and consumes a cancelled or changed target", async () => {
    for (const kind of ["changed", "cancelled"] as const) {
      const { inspect, run, bridge } = sample();
      await inspect();
      bridge.activate.mockResolvedValueOnce({ kind });
      const result = run("activate", { index: 1 });
      expect(await run("activate", { index: 1 })).toEqual({ kind: "expired" });
      expect(await result).toEqual({ kind });
      expect(bridge.activate).toHaveBeenCalledOnce();
      expect(bridge.close).toHaveBeenCalledOnce();
    }
  });
  it("expires and never retries an uncertain result", async () => {
    vi.useFakeTimers();
    const { inspect, run, bridge } = sample();
    await inspect();
    await vi.advanceTimersByTimeAsync(90_001);
    expect(bridge.close).toHaveBeenCalledOnce();
    expect(await run("activate", { index: 1 })).toEqual({ kind: "expired" });
    await inspect();
    bridge.activate.mockRejectedValueOnce(new Error("lost connection"));
    expect(await run("activate", { index: 1 })).toEqual({ kind: "uncertain" });
    expect(bridge.activate).toHaveBeenCalledOnce();
  });
  it("closes empty or failed helpers without exposing native errors", async () => {
    const { open, bridge } = sample();
    bridge.list.mockResolvedValueOnce([]);
    expect(await open()).toEqual({ kind: "windows", items: [] });
    bridge.list.mockRejectedValueOnce(new Error("private"));
    expect(await open()).toEqual({ kind: "unavailable" });
    expect(bridge.close).toHaveBeenCalledTimes(2);
  });
});
describe("native adapter launch", () => {
  it.each([
    "linux",
    "darwin",
    "win32",
  ] as const)("bundles the %s helper without provider credentials or tool paths", (platform) => {
    const { file, env, args } = helperSpec(
      platform,
      {
        OPENAI_API_KEY: "private",
        SUBQ_API_KEY: "private",
        PATH: "bad",
        PYTHONPATH: "bad",
        NODE_OPTIONS: "bad",
        LD_PRELOAD: "bad",
        SystemRoot: "C:\\Windows",
      },
      "pt-BR",
    );
    expect(file).toBe(
      {
        linux: "/usr/bin/python3",
        darwin: "/usr/bin/osascript",
        win32: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      }[platform],
    );
    expect(env.PRAXIS_LANG).toBe("pt-BR");
    expect(JSON.stringify(env)).not.toMatch(/private|bad/);
    const body = args.at(-1) ?? "";
    const code = platform === "win32" ? Buffer.from(body, "base64").toString("utf16le") : body;
    expect(code).toContain("Activate this control?");
    expect(code).toContain("Ativar este controle?");
    expect(body.length).toBeLessThan(32000);
  });
});
