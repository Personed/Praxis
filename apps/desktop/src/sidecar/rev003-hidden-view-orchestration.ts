import {
  hiddenViewScenarioPlan as canonicalHiddenViewScenarioPlan,
  orchestrateHiddenViewProbe as canonicalOrchestrateHiddenViewProbe,
  rev003HiddenViewRequiredStates as canonicalRev003HiddenViewRequiredStates,
  // @ts-expect-error canonical .mjs orchestration is bundled into the sidecar, never resolved as a loose runtime file.
} from "../../scripts/orchestrate-rev003-hidden-view-probe.mjs";

/**
 * Compiled probe-side orchestration boundary. The canonical validator and
 * packaging implementation are imported at sidecar build time and bundled into
 * out/sidecar/index.js by esbuild; the packaged application never resolves the
 * scripts directory or loose .mjs files at runtime.
 */
export const rev003HiddenViewRequiredStates = canonicalRev003HiddenViewRequiredStates;
export const hiddenViewScenarioPlan = canonicalHiddenViewScenarioPlan;
export const orchestrateHiddenViewProbe = canonicalOrchestrateHiddenViewProbe;
