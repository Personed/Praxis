import type { StartupRendererMilestone } from "../../../shared/startup";

/** Reports renderer-owned milestones against the main process startup clock. */
export function reportRendererStartup(milestone: StartupRendererMilestone): void {
  const probe = (
    window as unknown as {
      __MODUS_SECURITY_RUNTIME_PROBE__?: {
        emit?: (type: string, details?: Record<string, unknown>) => void;
      };
    }
  ).__MODUS_SECURITY_RUNTIME_PROBE__;
  if (milestone === "renderer.first-commit") {
    probe?.emit?.("renderer-boot", { milestone, rendererElapsedMs: performance.now() });
  }
  if (!window.modus) {
    return;
  }

  void window.modus.app
    .startupMetric({ milestone, rendererElapsedMs: performance.now() })
    .catch((error: unknown) => {
      console.warn("Unable to report renderer startup milestone.", error);
    });
}
