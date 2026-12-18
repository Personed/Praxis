/**
 * Node sidecar entry — runs src/main services on plain Node via electron-shim.
 * Mirrors main/index.ts's whenReady chain minus window/menu/update-service.
 * Env: MODUS_RPC_PORT (default 0), MODUS_RPC_TOKEN (required by Tauri spawn).
 */
import { join } from "node:path";
import {
  shutdownProviderAuthOperations,
  startRemoteModelCatalog,
  stopRemoteModelCatalog,
} from "../main/agent/model-service";
import { recoverInterruptedReviewContextExecutions } from "../main/agent/review-context-execution";
import { ReviewDeliveryStore } from "../main/agent/review-delivery-store";
import { reconcileReviewRuntimeLeases } from "../main/agent/review-runtime-recovery";
import {
  reconcileOrphanedAgentRunsAtStartup,
  shutdownAgentRuntime,
} from "../main/agent/runtime-registry";
import { disposeAllReaSessions } from "../main/agent/tools/rea-tools";
import {
  closeAutomationServiceWindow,
  startAutomationService,
  stopAutomationService,
  wakeAutomationService,
} from "../main/automations/automation-service-instance";
import { reviewRunCaptureRegistry } from "../main/browser/review-capture-owner";
import {
  hiddenViewProbeProvisioningActivated,
  runRev003HiddenViewProbeProvisioning,
} from "../main/browser/review-hidden-view-probe-provisioning";
import {
  initializeComposioService,
  shutdownComposioService,
} from "../main/composio/composio-service-instance";
import { databasePath, getDatabase, isGroupsMigrationPendingOnDisk } from "../main/db/database";
import { openDatabaseAtStartup } from "../main/db/database-startup";
import { desktopAssist } from "../main/desktop-assist/service";
import { IPC_CHANNELS } from "../main/ipc/channels";
import { registerAppIpc } from "../main/ipc/register-app-ipc";
import { registerTrustedSender } from "../main/ipc/trusted-sender";
import { installLocalModelsLogFile } from "../main/local-models/local-models-log-file";
import {
  getToolFilterController,
  startLocalModels,
  stopLocalModels,
} from "../main/local-models/startup";
import { disposeAllMcp } from "../main/mcp/mcp-service";
import { createStartupTimeline } from "../main/startup/startup-timeline";
import { terminalReverseOperationsFromEnv } from "../main/terminal/terminal-reverse-owner";
import { shutdownTerminals } from "../main/terminal/terminal-service";
import { app, BrowserWindow, mainWebContents, powerMonitor } from "./electron-shim";
import { runPackagedSecurityProbe } from "./packaged-security-probe";
import { runRev003ConsumerProbeEntrypoint } from "./rev003-consumer-probe-entrypoint";
import {
  rev003HiddenViewProbeActivated,
  runRev003HiddenViewProbeEntrypoint,
} from "./rev003-hidden-view-probe-entrypoint";
import { runReviewSmokeProbeEntrypoint } from "./review-smoke-probe";
import "./rev003-hidden-view-orchestration";
import { startRpcServer } from "./rpc";
import {
  nativeWindowControlsAvailable,
  startNativeWindowStateMonitor,
} from "./window-controls-reverse";

const startupTimeline = createStartupTimeline();
const SHUTDOWN_DRAIN_TIMEOUT_MS = 5_000;

function drainShutdown(tasks: Promise<unknown>[]): Promise<void> {
  return new Promise((resolve) => {
    const timeout = setTimeout(resolve, SHUTDOWN_DRAIN_TIMEOUT_MS);
    timeout.unref?.();
    void Promise.allSettled(tasks).then(() => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

async function main(): Promise<void> {
  startupTimeline.mark("sidecar.entry");
  const token = process.env.MODUS_RPC_TOKEN;
  if (!token) {
    throw new Error("MODUS_RPC_TOKEN is required");
  }
  // Start the reverse lifecycle bridge eagerly when the Tauri shell activates
  // the Rust terminal owner; renderer-created terminals must invalidate the
  // managed-process bus before any agent tool happens to use reverse RPC.
  terminalReverseOperationsFromEnv();
  const rpc = await startRpcServer(Number(process.env.MODUS_RPC_PORT ?? 0), token);
  // stdout handshake line consumed by the Tauri spawn code.
  console.log(`MODUS_RPC_READY ${rpc.port}`);
  // The RPC boundary replaces the real webContents: mark the shared shim
  // webContents trusted so assertTrustedSender accepts dispatches.
  registerTrustedSender(mainWebContents, mainWebContents.mainFrame.url);
  startupTimeline.mark("sidecar.rpc-ready");
  if (process.env.MODUS_PACKAGED_SECURITY_PROBE === "1") {
    void runPackagedSecurityProbe().catch((error: unknown) => {
      console.error("[packaged-security-probe] unhandled failure", error);
    });
  }

  if (isGroupsMigrationPendingOnDisk(databasePath())) {
    console.warn("Groups migration pending on disk; running without splash.");
  }
  const opened = openDatabaseAtStartup({
    open: (options) => getDatabase(options),
    showErrorBox: (title, content) => console.error(`[startup] ${title}: ${content}`),
    quit: () => process.exit(1),
    showMigrationError: (error) => {
      console.error(`[startup] groups migration failed:`, error);
      return "quit";
    },
    showBackup: () => {},
  });
  if (!opened) return;
  startupTimeline.mark("sidecar.db-open");

  reconcileOrphanedAgentRunsAtStartup();
  try {
    recoverInterruptedReviewContextExecutions((scope, error) => {
      console.warn("[startup] Review attempt remains unresolved.", scope.runId, error);
    });
  } catch (error) {
    console.warn("[startup] Could not scan for interrupted review attempts.", error);
  }
  // Capture startup work synchronously, then let IPC serve the renderer while
  // the bounded lease RPCs run. Delivery still waits for reconciliation.
  const reviewRecovery = (async () => {
    startupTimeline.mark("sidecar.review-recovery-start");
    const through = new ReviewDeliveryStore().pendingThrough();
    try {
      const reconciliation = await reconcileReviewRuntimeLeases();
      if (
        reconciliation.failed > 0 ||
        reconciliation.residual > 0 ||
        reconciliation.uncertainOwner > 0
      ) {
        console.warn(
          "[startup] Runtime lease reconciliation incomplete; rows remain eligible next boot.",
          reconciliation,
        );
      }
    } catch (error) {
      console.warn("[startup] Could not scan runtime leases for reconciliation.", error);
    }
    try {
      new ReviewDeliveryStore().recoverPending(
        (scope, error) => {
          console.warn("[startup] Review result recovery failed.", scope.runId, error);
        },
        { through, onDelivery: (event) => mainWebContents.send(IPC_CHANNELS.agentEvent, event) },
      );
    } catch (error) {
      console.warn("[startup] Could not scan the review delivery outbox.", error);
    }
  })()
    .catch((error: unknown) => {
      console.warn("[startup] Review recovery deferred until next boot.", error);
    })
    .finally(() => startupTimeline.mark("sidecar.review-recovery-end"));

  registerAppIpc({
    toolFilter: getToolFilterController(app.getPath("userData")),
  });
  startupTimeline.mark("sidecar.ipc-registered");

  const notifyModelCatalogChanged = () => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(IPC_CHANNELS.modelCatalogChanged);
    }
  };
  startRemoteModelCatalog(notifyModelCatalogChanged);
  powerMonitor.on("resume", wakeAutomationService);
  installLocalModelsLogFile(join(app.getPath("userData"), "logs"));

  // A virtual window object exists so services that fan events out through
  // BrowserWindow.getAllWindows() keep working; send() broadcasts over RPC.
  const virtualWindow = new BrowserWindow();
  if (nativeWindowControlsAvailable()) {
    startNativeWindowStateMonitor(
      (transition) => {
        reviewRunCaptureRegistry.recordWindowTransition(transition.type, transition.visibility);
      },
      200,
      (state) => virtualWindow.applyNativeWindowState(state),
    );
  }
  startAutomationService(virtualWindow as unknown as import("electron").BrowserWindow);
  // Hidden-view probe mode uses one same-process sequence: normal service startup,
  // then provisioning, then entrypoint validation/execution.
  startLocalModels(app.getPath("userData"));
  const probeProvisioning = hiddenViewProbeProvisioningActivated(process.env);
  const probeActivated = rev003HiddenViewProbeActivated(process.env);
  if (probeProvisioning || probeActivated) {
    await initializeComposioService().catch(() => undefined);
    const provision = async () => {
      if (probeProvisioning) {
        await runRev003HiddenViewProbeProvisioning(process.env, { virtualWindow });
      }
    };
    if (probeActivated) {
      void runRev003HiddenViewProbeEntrypoint(process.env, { virtualWindow, provision }).catch(
        (error: unknown) => {
          console.error("[rev003-hidden-view-probe] unhandled failure", error);
        },
      );
    } else {
      await provision();
    }
  } else {
    void initializeComposioService().catch(() => undefined);
  }
  if (process.env.MODUS_REV003_CONSUMER_PROBE === "1") {
    void runRev003ConsumerProbeEntrypoint(process.env, {
      rpcPort: rpc.port,
      rpcToken: token,
    }).catch((error: unknown) => {
      console.error("[rev003-consumer-probe] unhandled failure", error);
    });
  }

  let shutdownStarted = false;
  async function shutdown(): Promise<void> {
    if (shutdownStarted) return;
    shutdownStarted = true;
    desktopAssist.close();
    stopLocalModels();
    stopRemoteModelCatalog();
    shutdownTerminals();
    closeAutomationServiceWindow();
    rpc.close();
    await drainShutdown([
      reviewRecovery,
      (async () => {
        await stopAutomationService();
        await shutdownAgentRuntime();
      })(),
      disposeAllReaSessions(),
      shutdownProviderAuthOperations(),
      (async () => {
        try {
          await shutdownComposioService();
        } finally {
          await disposeAllMcp();
        }
      })(),
    ]);
    process.exit(0);
  }
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  startupTimeline.mark("sidecar.ready");
  console.log("MODUS_SIDECAR_READY");
  void runReviewSmokeProbeEntrypoint(process.env, {
    rpcPort: rpc.port,
    rpcToken: token,
  }).catch((error: unknown) => {
    console.error("[review-smoke-probe] unhandled failure", error);
  });
}

void main().catch((error: unknown) => {
  console.error("Sidecar failed to boot.", error);
  process.exit(1);
});
