import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  hiddenViewScenarioPlan,
  orchestrateHiddenViewProbe,
  rev003HiddenViewRequiredStates,
} from "./rev003-hidden-view-orchestration";

describe("compiled hidden-view probe orchestration boundary", () => {
  it("reexports the canonical six-state orchestration without runtime script dependency", () => {
    expect(rev003HiddenViewRequiredStates).toHaveLength(6);
    expect(hiddenViewScenarioPlan("window_hidden", "http://127.0.0.1/fixture")).toMatchObject({
      hiddenState: "window_hidden",
    });
    expect(typeof orchestrateHiddenViewProbe).toBe("function");
    const build = readFileSync("apps/desktop/package.json", "utf8");
    expect(build).toContain("esbuild src/sidecar/index.ts --bundle");
  });
});
