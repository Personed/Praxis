import { Mic01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useShellText } from "../../lib/shellText";
import { formatDictationClock } from "./dictationModel";
import { isDictationLive } from "./dictationSessionModel";
import type { DictationController } from "./useDictation";

/**
 * Toolbar record pill. When the runtime cannot dictate it stays visible but inert
 * (`aria-disabled`), with the precise reason as its tooltip and description.
 */
export function DictationButton({ controller }: { controller: DictationController }) {
  const { availability, phase, seconds, toggle } = controller;
  const recording = isDictationLive(phase);
  const t = useShellText();
  const reason = availability.available ? undefined : t(availability.reason);
  const label = t(recording ? "dictation.stop" : "dictation.dictate");
  return (
    <button
      aria-description={reason}
      aria-disabled={reason ? true : undefined}
      aria-label={label}
      aria-pressed={recording}
      className="prompt-bar__tool prompt-bar__tool--expand prompt-bar__record"
      data-recording={recording ? "" : undefined}
      data-testid="composer-dictation-button"
      data-unavailable={reason ? "" : undefined}
      onClick={() => {
        if (!reason) toggle();
      }}
      onMouseDown={(event) => event.preventDefault()}
      title={reason ?? t(recording ? "dictation.stopAndInsert" : "dictation.dictate")}
      type="button"
    >
      <HugeiconsIcon icon={Mic01Icon} size={15} strokeWidth={2} />
      <span aria-hidden className="prompt-bar__tool-label">
        {recording ? formatDictationClock(seconds) : t("dictation.dictate")}
      </span>
    </button>
  );
}
