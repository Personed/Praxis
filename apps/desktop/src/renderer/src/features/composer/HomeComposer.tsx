import { useState } from "react";
import AISuggestions, { type AISuggestion } from "../../components/ui/ai-suggestions";
import { modelThinkingOptions, selectedThinkingOption } from "../../lib/modelThinking";
import { useShellText } from "../../lib/shellText";
import { Composer, type ComposerProps } from "./Composer";
import { isPickableModel } from "./SessionModelPicker";

type HomeComposerProps = Omit<
  ComposerProps,
  "branchControl" | "model" | "onSubmit" | "selectors"
> & {
  /** App default model from Settings; "" when none is configured. */
  defaultModelId: string;
  /** Model picked for the first message; "" = follow the app default. */
  heroModel: string;
  onHeroModelChange(modelId: string): void;
  onSubmit(
    ...args: [...Parameters<ComposerProps["onSubmit"]>, thinkingVariant?: string]
  ): ReturnType<ComposerProps["onSubmit"]>;
};

/**
 * Home (hero) composer: there is no chat yet, so the model comes from the host-held
 * pick or the app default. The model chip is the only way to make it sendable when no
 * default is configured, so it is wired here rather than left to the host.
 */
export function HomeComposer({
  defaultModelId,
  heroModel,
  onHeroModelChange,
  onSubmit,
  models,
  contextItems,
  draft,
  onDraftChange,
  ...rest
}: HomeComposerProps) {
  const t = useShellText();
  const modelId = heroModel || defaultModelId;
  const model = models.find((item) => item.id === modelId);
  const options = model && isPickableModel(models, modelId) ? modelThinkingOptions(model) : [];
  const [effort, setEffort] = useState<{ modelId: string; value: string }>();
  const selected =
    effort?.modelId === modelId
      ? options.find((option) => option.value === effort.value)
      : undefined;
  const current = model && (selected ?? selectedThinkingOption(model));
  const suggestions: AISuggestion[] = [
    { id: "plan-feature", label: t("shell.homeSuggestion.planFeature") },
    { id: "fix-bug", label: t("shell.homeSuggestion.fixBug") },
    { id: "review-project", label: t("shell.homeSuggestion.reviewProject") },
    { id: "explain-codebase", label: t("shell.homeSuggestion.explainCodebase") },
  ];
  const composerEmpty =
    draft !== undefined &&
    draft.value.trim().length === 0 &&
    draft.images.length === 0 &&
    draft.selectedSkills.length === 0 &&
    contextItems.length === 0;

  function selectSuggestion(suggestion: AISuggestion): void {
    if (!onDraftChange) return;
    onDraftChange((current) => ({ ...current, value: suggestion.label, parts: undefined }));
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {composerEmpty && onDraftChange ? (
        <AISuggestions
          label={t("shell.homeSuggestions")}
          onSelect={selectSuggestion}
          suggestions={suggestions}
        />
      ) : null}
      <Composer
        {...rest}
        contextItems={contextItems}
        {...(draft === undefined ? {} : { draft })}
        {...(onDraftChange ? { onDraftChange } : {})}
        selectors={{
          modelLabel:
            model && isPickableModel(models, modelId)
              ? heroModel
                ? model.name
                : t("shell.modelDefault", { name: model.name })
              : t("shell.pickModel"),
          onModelChange: (next) => {
            if (next !== modelId) setEffort(undefined);
            onHeroModelChange(next);
          },
          efforts: options.length > 1 ? options : [],
          effort: current?.value,
          onEffortChange: (value) => setEffort({ modelId, value }),
        }}
        model={modelId}
        onSubmit={(...args) => (selected ? onSubmit(...args, selected.value) : onSubmit(...args))}
        models={models}
      />
    </div>
  );
}
