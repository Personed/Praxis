import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Structural proof of the startup wiring: lease reconciliation must run after
 * the interrupted-attempt recovery and before the delivery outbox recovery
 * publishes anything — a review result is never published while its consumer
 * lease is silently unreconciled. The scan call is awaited but internally
 * paginated/RPC-timeout/deadline bounded, so the boot cannot hang.
 */
const sidecar = readFileSync(new URL("../../sidecar/index.ts", import.meta.url), "utf8");

describe("runtime lease reconciliation startup wiring", () => {
  it("integrates the reconciliation scanner in boot order before the outbox", () => {
    expect(sidecar).toContain("import { reconcileReviewRuntimeLeases }");
    const interrupted = sidecar.indexOf("recoverInterruptedReviewContextExecutions(");
    const reconcile = sidecar.indexOf("await reconcileReviewRuntimeLeases(");
    const outbox = sidecar.indexOf("new ReviewDeliveryStore().recoverPending(");
    expect(interrupted).toBeGreaterThan(-1);
    expect(reconcile).toBeGreaterThan(interrupted);
    expect(outbox).toBeGreaterThan(reconcile);
  });

  it("keeps startup responsive during lease RPC and drains recovery during shutdown", () => {
    const task = sidecar.indexOf("const reviewRecovery = (async");
    const register = sidecar.indexOf("registerAppIpc({");
    expect(task).toBeGreaterThan(0);
    expect(register).toBeGreaterThan(task);
    expect(sidecar.slice(task, register)).toContain("onDelivery:");
    expect(sidecar.slice(task, register)).toContain("pendingThrough()");
    expect(sidecar.slice(0, register)).not.toContain("await reviewRecovery");
    expect(sidecar.slice(register)).toMatch(/drainShutdown\(\[\s*reviewRecovery,/);
  });

  it("is fail-safe: scan failure/residual never throws into startup", () => {
    expect(sidecar).toContain("Could not scan runtime leases for reconciliation.");
    expect(sidecar).toContain("rows remain eligible next boot");
  });
});
