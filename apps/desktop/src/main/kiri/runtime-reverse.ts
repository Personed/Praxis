/** Node consumer of the REV-004 RuntimeManager reverse-RPC contract. */

import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { capturedKiriRuntimeReverseEnv } from "../../sidecar/electron-shim";
import { ReverseRpcClient } from "../../sidecar/reverse-rpc";

export class KiriRuntimeReverseUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KiriRuntimeReverseUnavailableError";
  }
}

const requiredString = z.string().trim().min(1);
const preparationPollIntervalMs = 1_000;
const preparationWaitMs = 60 * 60_000;
const runtimeOwnership = z.enum(["managed", "external_compatible", "external_incompatible"]);

const runtimeOperationSchema = z
  .object({
    schemaVersion: z.literal(1),
    requestId: requiredString,
    operationId: requiredString,
    installationId: requiredString,
    consumerId: requiredString,
    contractRevision: requiredString,
    state: requiredString,
    stage: requiredString,
    platform: requiredString,
    artifactVersion: z.string(),
    artifactDigest: z.string(),
    manifestSelected: z.string(),
    ownership: runtimeOwnership,
    checkpointId: requiredString,
    eventSequence: z.number().int().nonnegative(),
    diagnosticRefs: z.array(z.string()),
    compatibleProfileKey: requiredString,
    createdAt: requiredString,
    updatedAt: requiredString,
  })
  .refine(
    (operation) =>
      operation.state !== "ready" ||
      (operation.stage === "verify_capabilities" &&
        operation.artifactVersion.trim().length > 0 &&
        /^[a-f0-9]{64}$/.test(operation.artifactDigest) &&
        operation.manifestSelected.trim().length > 0),
    "Kiri readiness requires verified capabilities and selected artifact provenance",
  );

const runtimeEventSchema = z.object({
  sequence: z.number().int().positive(),
  type: requiredString,
  payload: z.unknown(),
  createdAt: requiredString,
});

const cancelOutcomeSchema = z
  .object({
    outcome: z.enum(["confirmed_cancelled", "outcome_unknown"]),
    consumerId: requiredString,
    operationId: z.string().optional(),
    cancelIntentPersisted: z.boolean(),
    stopSharedInstallation: z.boolean(),
    observedCancellation: z.boolean(),
    automaticCleanupReplayAllowed: z.literal(false),
  })
  .refine(
    (outcome) => (outcome.outcome === "confirmed_cancelled") === outcome.observedCancellation,
    "confirmed cancellation requires observed cancellation",
  );

const diagnosticsOutcomeSchema = z.object({
  path: requiredString,
  externalSharing: z.literal(false),
});

const preparationProbeControlInputSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("stall_before_acquire"),
    controlId: requiredString,
    installationId: requiredString,
    compatibleProfileKey: requiredString,
    stallMs: z.number().int().min(1).max(120_000),
  }),
  z.object({
    mode: z.literal("terminal_fail_before_acquire"),
    controlId: requiredString,
    installationId: requiredString,
    compatibleProfileKey: requiredString,
  }),
  z.object({
    mode: z.literal("clear"),
    installationId: requiredString,
    compatibleProfileKey: requiredString,
  }),
]);

const preparationProbeControlOutcomeSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("stall_before_acquire"),
    controlId: requiredString,
    installationId: requiredString,
    compatibleProfileKey: requiredString,
    stallMs: z.number().int().min(1).max(120_000),
    oneShot: z.literal(true),
  }),
  z.object({
    mode: z.literal("terminal_fail_before_acquire"),
    controlId: requiredString,
    installationId: requiredString,
    compatibleProfileKey: requiredString,
    oneShot: z.literal(true),
  }),
  z.object({
    mode: z.literal("clear"),
    installationId: requiredString,
    compatibleProfileKey: requiredString,
    removed: z.boolean(),
  }),
]);

export const ensureReadyInputSchema = z.object({
  requestId: requiredString,
  consumerId: requiredString,
  installationId: requiredString,
  compatibleProfileKey: requiredString,
  platform: requiredString,
  ownership: runtimeOwnership,
});

export type KiriRuntimeOperation = z.infer<typeof runtimeOperationSchema>;
export type KiriRuntimeEvent = z.infer<typeof runtimeEventSchema>;
export type KiriRuntimeCancelOutcome = z.infer<typeof cancelOutcomeSchema>;
export type KiriEnsureReadyInput = z.infer<typeof ensureReadyInputSchema>;
export type KiriPreparationProbeControlInput = z.infer<typeof preparationProbeControlInputSchema>;

let cachedKey: string | undefined;
let cachedClient: ReverseRpcClient | undefined;

function endpointFromCapturedEnv(): { port: number; token: string } {
  const captured = capturedKiriRuntimeReverseEnv();
  if (!captured.port || !captured.token) {
    throw new KiriRuntimeReverseUnavailableError(
      "Kiri RuntimeManager bridge is not configured for this sidecar.",
    );
  }
  const port = Number(captured.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new KiriRuntimeReverseUnavailableError(
      `Kiri RuntimeManager bridge port is invalid: ${captured.port}`,
    );
  }
  return { port, token: captured.token };
}

function client(): ReverseRpcClient {
  const endpoint = endpointFromCapturedEnv();
  const key = `${endpoint.port}:${endpoint.token}`;
  if (!cachedClient || cachedKey !== key) {
    cachedClient?.close();
    cachedKey = key;
    cachedClient = new ReverseRpcClient(endpoint);
  }
  return cachedClient;
}

async function invokeContract<T>(
  operation: string,
  params: unknown,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
): Promise<T> {
  let value: unknown;
  try {
    value = await client().invoke<unknown>(operation, params, signal);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    if (error instanceof KiriRuntimeReverseUnavailableError) throw error;
    throw new KiriRuntimeReverseUnavailableError(
      `Kiri RuntimeManager bridge is unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new KiriRuntimeReverseUnavailableError(
      `Kiri RuntimeManager bridge returned malformed ${operation} payload.`,
    );
  }
  return parsed.data;
}

export async function ensureKiriRuntimeReady(
  input: KiriEnsureReadyInput,
  signal?: AbortSignal,
): Promise<KiriRuntimeOperation> {
  return await invokeContract(
    "ensureReady",
    ensureReadyInputSchema.parse(input),
    runtimeOperationSchema,
    signal,
  );
}

export async function getKiriRuntimeOperation(
  operationId: string,
  signal?: AbortSignal,
): Promise<KiriRuntimeOperation | null> {
  return await invokeContract(
    "getOperation",
    { operationId },
    runtimeOperationSchema.nullable(),
    signal,
  );
}

/** Waits on the persisted operation returned by admission, including shared preparation. */
export async function waitForKiriRuntimeReady(
  input: KiriEnsureReadyInput,
  signal?: AbortSignal,
  preparationWaitOverrideMs?: number,
): Promise<KiriRuntimeOperation> {
  const request = ensureReadyInputSchema.parse(input);
  const boundedOverride =
    preparationWaitOverrideMs === undefined
      ? undefined
      : z.number().int().min(100).max(60_000).parse(preparationWaitOverrideMs);
  const deadline = AbortSignal.timeout(boundedOverride ?? preparationWaitMs);
  const waitSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const matchesProfile = (operation: KiriRuntimeOperation): boolean =>
    operation.installationId === request.installationId &&
    operation.compatibleProfileKey === request.compatibleProfileKey &&
    operation.platform === request.platform;

  try {
    let operation = await ensureKiriRuntimeReady(request, waitSignal);
    if (!matchesProfile(operation)) {
      throw new KiriRuntimeReverseUnavailableError(
        "Kiri RuntimeManager returned a different preparation profile.",
      );
    }
    while (operation.state === "preparing") {
      await delay(preparationPollIntervalMs, undefined, { signal: waitSignal });
      const next = await getKiriRuntimeOperation(operation.operationId, waitSignal);
      if (!next || next.operationId !== operation.operationId || !matchesProfile(next)) {
        throw new KiriRuntimeReverseUnavailableError(
          "Kiri RuntimeManager lost the admitted preparation operation.",
        );
      }
      operation = next;
    }
    return operation;
  } catch (error) {
    if (deadline.aborted && !signal?.aborted) {
      throw new KiriRuntimeReverseUnavailableError(
        "Kiri preparation did not settle before the deadline.",
      );
    }
    throw error;
  }
}

export async function readKiriRuntimeEvents(
  operationId: string,
  afterSequence = 0,
  signal?: AbortSignal,
): Promise<KiriRuntimeEvent[]> {
  return await invokeContract(
    "readEvents",
    { operationId, afterSequence },
    z.array(runtimeEventSchema),
    signal,
  );
}

export async function cancelKiriRuntimeConsumer(
  consumerId: string,
  signal?: AbortSignal,
): Promise<KiriRuntimeCancelOutcome> {
  return await invokeContract("cancelConsumer", { consumerId }, cancelOutcomeSchema, signal);
}

export async function retryKiriRuntimeOperation(
  operationId: string,
  signal?: AbortSignal,
): Promise<KiriRuntimeOperation> {
  return await invokeContract("retry", { operationId }, runtimeOperationSchema, signal);
}

export async function exportKiriRuntimeDiagnostics(
  operationId: string,
  directory: string,
  signal?: AbortSignal,
): Promise<{ path: string; externalSharing: false }> {
  return await invokeContract(
    "exportDiagnostics",
    { operationId, directory },
    diagnosticsOutcomeSchema,
    signal,
  );
}

/** Configures a one-shot probe-controlled stall inside the real preparation worker.
 * The Rust boundary rejects this operation unless the packaged host was launched
 * with MODUS_REV003_CONSUMER_PROBE=1; normal production has no control surface. */
export async function configureKiriRuntimePreparationProbeControl(
  input: KiriPreparationProbeControlInput,
  signal?: AbortSignal,
): Promise<z.infer<typeof preparationProbeControlOutcomeSchema>> {
  return await invokeContract(
    "configurePreparationProbeControl",
    preparationProbeControlInputSchema.parse(input),
    preparationProbeControlOutcomeSchema,
    signal,
  );
}

/** Test hook: close the cached loopback connection without exposing credentials. */
export function closeKiriRuntimeReverseClient(): void {
  cachedClient?.close();
  cachedClient = undefined;
  cachedKey = undefined;
}
