import type { ModelInfo, ThinkingOption } from "../../../../shared/contracts";
import { isHiddenPickerModel, selectableModels } from "../../lib/modelPickerModels";
import { modelThinkingOptions, selectedThinkingOption } from "../../lib/modelThinking";

export const MODEL_RUN_ACTIVE_ERROR = "Can't change the model while a run is active.";

export type PromptBarModel = { key: string; name: string; tag: string };

/** Picker rows for the prompt bar: enabled, available, non-hidden models in order. */
export function promptBarModels(models: readonly ModelInfo[]): PromptBarModel[] {
  return selectableModels(models.filter((model) => model.available && model.enabled)).map(
    (model) => ({
      key: model.id,
      name: model.name,
      tag: model.providerName ?? model.provider,
    }),
  );
}

export function isPickableModel(models: readonly ModelInfo[], modelId: string): boolean {
  const model = models.find((item) => item.id === modelId);
  return Boolean(model && !isHiddenPickerModel(model) && model.available && model.enabled);
}

/** Effort chosen in this composer, remembered for one session/model pair. */
export type SavedSessionEffort = { sessionId: string; modelId: string; value: string };

/** Model chip label; the host localizes `pick` and `default`. */
export type SessionModelLabel =
  | { kind: "pick" }
  | { kind: "model"; name: string }
  | { kind: "default"; name: string };

export type SessionModelSelectorsInput = {
  sessionId: string;
  storedModelId: string | undefined;
  defaultModelId: string;
  models: readonly ModelInfo[];
  modelsReady: boolean;
  isRunning: boolean;
  saving: boolean;
  savedEffort: SavedSessionEffort | undefined;
};

export type SessionModelSelectorsState = {
  /** Stored session model, else the default; empty when neither is set. */
  effectiveId: string;
  label: SessionModelLabel;
  /** Effort options, shown only when the model offers a real choice. */
  efforts: ThinkingOption[];
  effort?: string;
  disabled: boolean;
  /** Whether the host shows the "model locked while running" reason. */
  runningReason: boolean;
  /** Whether sending is blocked: unusable effective model, or a save in flight. */
  blocked: boolean;
};

export function sessionModelSelectorsState(
  input: SessionModelSelectorsInput,
): SessionModelSelectorsState {
  const { models, storedModelId, defaultModelId, savedEffort } = input;
  const effectiveId = storedModelId || defaultModelId;
  const blocked =
    input.modelsReady && Boolean(effectiveId) && !isPickableModel(models, effectiveId);
  const effective = models.find((model) => model.id === effectiveId);
  const options = !blocked && effective ? modelThinkingOptions(effective) : [];
  const saved =
    savedEffort?.sessionId === input.sessionId && savedEffort.modelId === effectiveId
      ? options.find((option) => option.value === savedEffort.value)
      : undefined;
  const defaultName = models.find((model) => model.id === defaultModelId)?.name ?? defaultModelId;
  const label: SessionModelLabel =
    blocked || !effectiveId
      ? { kind: "pick" }
      : storedModelId
        ? { kind: "model", name: effective?.name ?? storedModelId }
        : { kind: "default", name: defaultName };
  const effort = (saved ?? (effective ? selectedThinkingOption(effective) : undefined))?.value;
  return {
    effectiveId,
    label,
    efforts: options.length > 1 ? options : [],
    ...(effort !== undefined ? { effort } : {}),
    disabled: input.isRunning || input.saving,
    runningReason: input.isRunning,
    blocked: blocked || input.saving,
  };
}

/** `agent.setModel` payload; an empty variant keeps the model's own effort. */
export function sessionModelSaveRequest(
  sessionId: string,
  model: string,
  thinkingVariant?: string,
): { sessionId: string; model: string; thinkingVariant?: string } {
  return { sessionId, model, ...(thinkingVariant ? { thinkingVariant } : {}) };
}

/** Effort remembered after a successful save; saving only a model forgets it. */
export function savedSessionEffort(
  sessionId: string,
  model: string,
  thinkingVariant?: string,
): SavedSessionEffort | undefined {
  return thinkingVariant ? { sessionId, modelId: model, value: thinkingVariant } : undefined;
}

/** Whether the backend's mid-run rejection is shown as the localized running reason. */
export function isModelRunActiveError(message: string): boolean {
  return message.includes(MODEL_RUN_ACTIVE_ERROR);
}
