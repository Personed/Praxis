import { useMemo, useRef, useState } from "react";
import type { ModelInfo, ThinkingOption } from "../../../../shared/contracts";
import { useShellText } from "../../lib/shellText";
import {
  isModelRunActiveError,
  promptBarModels,
  type SavedSessionEffort,
  savedSessionEffort,
  sessionModelSaveRequest,
  sessionModelSelectorsState,
} from "./sessionModelSelectorsModel";

export { isPickableModel } from "./sessionModelSelectorsModel";

export type ComposerSelectors = {
  modelLabel?: string;
  onModelChange(model: string): void;
  efforts: readonly ThinkingOption[];
  effort?: string | undefined;
  onEffortChange(effort: string): void;
  disabled?: boolean;
  disabledReason?: string | undefined;
};

export function usePromptBarModels(models: readonly ModelInfo[]) {
  return useMemo(() => promptBarModels(models), [models]);
}

export function useSessionComposerSelectors({
  sessionId,
  storedModelId,
  defaultModelId,
  models,
  modelsReady,
  isRunning,
  onError,
  onChanged,
}: {
  sessionId: string;
  storedModelId: string | undefined;
  defaultModelId: string;
  models: ModelInfo[];
  modelsReady: boolean;
  isRunning: boolean;
  onError(message: string): void;
  onChanged(): void | Promise<void>;
}) {
  const t = useShellText();
  const [effort, setEffort] = useState<SavedSessionEffort>();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const runningReason = t("shell.modelRunning");
  const state = sessionModelSelectorsState({
    sessionId,
    storedModelId,
    defaultModelId,
    models,
    modelsReady,
    isRunning,
    saving,
    savedEffort: effort,
  });

  async function save(model: string, thinkingVariant?: string): Promise<void> {
    if (isRunning || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await window.modus.agent.setModel(sessionModelSaveRequest(sessionId, model, thinkingVariant));
      setEffort(savedSessionEffort(sessionId, model, thinkingVariant));
      await onChanged();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      onError(isModelRunActiveError(message) ? runningReason : message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const label = state.label;
  const modelLabel =
    label.kind === "pick"
      ? t("shell.pickModel")
      : label.kind === "model"
        ? label.name
        : t("shell.modelDefault", { name: label.name });
  const selectors: ComposerSelectors = {
    modelLabel,
    onModelChange: (next) => {
      if (next !== storedModelId) void save(next);
    },
    efforts: state.efforts,
    effort: state.effort,
    onEffortChange: (next) => void save(state.effectiveId, next),
    disabled: state.disabled,
    disabledReason: state.runningReason ? runningReason : undefined,
  };

  return { blocked: state.blocked, selectors };
}
