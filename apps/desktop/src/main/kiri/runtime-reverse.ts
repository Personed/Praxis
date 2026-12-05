/** Node consumer of the REV-004 RuntimeManager reverse-RPC contract. */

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

const runtimeOperationSchema = z.object({
  schemaVersion: z.number().int().positive(),
  requestId: requiredString,
  operationId: requiredString,
  installationId: requiredString,
  consumerId: requiredString,
  contractRevision: requiredString,
  state: requiredString,
  stage: requiredString,
  platform: requiredString,
  artifactVersion: requiredString,
  artifactDigest: requiredString,
  manifestSelected: requiredString,
  ownership: requiredString,
  checkpointId: requiredString,
  eventSequence: z.number().int().nonnegative(),
  diagnosticRefs: z.array(z.string()),
  compatibleProfileKey: requiredString,
  createdAt: requiredString,
  updatedAt: requiredString,
});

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
    (outcome) =>
      (outcome.outcome === "confirmed_cancelled") === outcome.observedCancellation,
    "confirmed cancellation requires observed cancellation",
  );

const diagnosticsOutcomeSchema = z.object({
  path: requiredString,
  externalSharing: z.literal(false),
});

export const ensureReadyInputSchema = z.object({
  requestId: requiredString,
  consumerId: requiredString,
  installationId: requiredString,
  compatibleProfileKey: requiredString,
  platform: requiredString,
  artifactVersion: requiredString,
  artifactDigest: requiredString,
  manifestSelected: requiredString,
  ownership: z.enum(["managed", "external"]),
});

export type KiriRuntimeOperation = z.infer<typeof runtimeOperationSchema>;
export type KiriRuntimeEvent = z.infer<typeof runtimeEventSchema>;
export type KiriRuntimeCancelOutcome = z.infer<typeof cancelOutcomeSchema>;
export type KiriEnsureReadyInput = z.infer<typeof ensureReadyInputSchema>;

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

/** Test hook: close the cached loopback connection without exposing credentials. */
export function closeKiriRuntimeReverseClient(): void {
  cachedClient?.close();
  cachedClient = undefined;
  cachedKey = undefined;
}
