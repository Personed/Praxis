import type { HarnessTaskState } from "../../../../shared/contracts";

/**
 * X1/HAR-01 structured preservation for real Pi compaction. Everything here is
 * pure data-in/string-out so the extension handler stays thin wiring: extract
 * session state from durable Modus stores, render a deterministic markdown
 * block, and append it to the native LLM summary. The block is what keeps
 * objective, criteria, decisions, active errors, evidence, and recoverable
 * spill references alive inside the compacted context.
 */

export type CompactionPreservationInput = {
  /** Durable task state (criteria, phase, verification), when tracked. */
  taskState?: HarnessTaskState | undefined;
  /** Free-text objective/goal when the runtime can resolve it. */
  objective?: string | undefined;
  /** Recent harness decisions, newest last, already summarized to one line each. */
  decisions?: readonly string[] | undefined;
  /**
   * Recent run failures the agent must not lose. The event store records no
   * resolution event, so these cannot be certified as still-active; the
   * section is labelled as recent failures, never as open errors.
   */
  activeErrors?: readonly string[] | undefined;
  /** Evidence summaries (QA checks, confirmations) worth keeping. */
  evidence?: readonly string[] | undefined;
  /**
   * Durable acceptance-criterion descriptions resolved from the session plan
   * (fingerprint-validated), keyed by criterionId. Opaque positional ids carry
   * no semantics on their own; the description is the criterion.
   */
  criterionDescriptions?: Record<string, string> | undefined;
  /** Recoverable spill ids (tool results spilled to storage, retrievable by id). */
  spillIds?: readonly string[] | undefined;
};

function section(title: string, items: readonly string[] | undefined): string[] {
  if (!items || items.length === 0) return [];
  // Items are never truncated: extraction already bounds the query (most
  // recent signals of the current run) and every dropped line would be state
  // the compacted session can no longer see. The durable event store remains
  // the complete record for anything summarized here.
  return [`### ${title}`, ...items.map((item) => `- ${item}`), ""];
}

const CRITERION_STATUS_LABEL: Record<string, string> = {
  pending: "pendente",
  verified: "verificado",
  failed: "falhou",
  unknown: "desconhecido",
  blocked: "bloqueado",
  user_confirmed: "confirmado pelo usuário",
};

/**
 * Render the deterministic preservation block. Empty input renders nothing, so
 * callers can append unconditionally.
 */
export function buildPreservationMarkdown(input: CompactionPreservationInput): string {
  const lines: string[] = [];
  const state = input.taskState;

  if (state || input.objective) {
    lines.push("### Objetivo e estado da tarefa");
    if (input.objective) {
      lines.push(`- Objetivo: ${input.objective}`);
    }
    if (state) {
      lines.push(
        `- Fase: ${state.phase}; verificação: ${state.verificationStatus}; classificação: ${state.classification.taskType}`,
      );
      if (state.revision) {
        lines.push(`- Revisão do workspace: ${state.revision}`);
      }
      if (state.evidenceRefs.length > 0) {
        lines.push("- Referências de evidência (eventos duráveis resolvíveis por id):");
        for (const ref of state.evidenceRefs) {
          const parts = [ref.eventId, ref.kind, ref.status];
          if (ref.criterionId) parts.push(`critério ${ref.criterionId}`);
          if (ref.revision) parts.push(`rev ${ref.revision}`);
          lines.push(`  - ${parts.join(" · ")}`);
        }
      }
    }
    lines.push("");
  }

  if (state && state.criteria.length > 0) {
    lines.push("### Critérios de aceitação");
    // Acceptance criteria are never truncated: a compacted session that loses
    // criteria loses the acceptance contract itself.
    for (const criterion of state.criteria) {
      const label = CRITERION_STATUS_LABEL[criterion.status] ?? criterion.status;
      const description = input.criterionDescriptions?.[criterion.criterionId];
      lines.push(
        `- [${label}] ${criterion.criterionId} (${criterion.source})${description ? ` — ${description}` : ""}`,
      );
    }
    lines.push("");
  }

  lines.push(...section("Decisões tomadas", input.decisions));
  lines.push(...section("Falhas recentes do run", input.activeErrors));
  lines.push(...section("Evidências", input.evidence));

  if (input.spillIds && input.spillIds.length > 0) {
    lines.push("### Referências spill recuperáveis");
    lines.push(
      "- Outputs grandes foram vertidos para armazenamento e continuam recuperáveis com retrieve_spilled_tool_result (argumento spill_id) usando estes IDs:",
    );
    // Every recoverable spill id is listed: truncating the manifest would
    // make the omitted outputs unrecoverable after compaction.
    for (const spillId of input.spillIds) {
      lines.push(`- ${spillId}`);
    }
    lines.push("");
  }

  if (lines.length === 0) return "";
  return [
    "",
    "---",
    "",
    "## Estado estruturado preservado (Modus harness — não descartar)",
    "",
    ...lines,
    "Estas informações são o estado autoritativo da tarefa em andamento e devem orientar a continuação do trabalho após a compactação.",
    "",
  ].join("\n");
}

/** Append the preservation block to a native compaction summary. */
export function appendPreservationToSummary(
  nativeSummary: string,
  input: CompactionPreservationInput,
): string {
  const block = buildPreservationMarkdown(input);
  if (!block) return nativeSummary;
  return `${nativeSummary}${block}`;
}
