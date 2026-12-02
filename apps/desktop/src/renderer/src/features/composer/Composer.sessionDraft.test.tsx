// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Composer, type ComposerDraft, createEmptyComposerDraft } from "./Composer";

afterEach(cleanup);

const PLACEHOLDER = "What will you build with Praxis?";

/** Mirrors ChatPane: the session owns the draft and rebuilds the object it passes down. */
function SessionHarness({
  onSend,
  visible = true,
}: {
  onSend(text: string): void;
  visible?: boolean;
}) {
  const [draft, setDraft] = useState<ComposerDraft>({
    ...createEmptyComposerDraft(),
    value: "ship it",
  });
  const [running, setRunning] = useState(false);
  if (!visible) return null;
  return (
    <Composer
      canSubmit
      contextItems={[]}
      cwd="/repo"
      draft={{
        images: draft.images,
        parts: draft.parts,
        selectedSkills: draft.selectedSkills,
        value: draft.value,
      }}
      integrated
      isRunning={running}
      model="openai/gpt-5"
      models={[]}
      onContextChange={vi.fn()}
      onDraftChange={(update) =>
        setDraft((current) => (typeof update === "function" ? update(current) : update))
      }
      onSubmit={async (message) => {
        onSend(message);
        setRunning(true);
        await Promise.resolve();
        setRunning(false);
      }}
      workspaceId="w1"
    />
  );
}

describe("session composer after send (regression of #526)", () => {
  it("clears the editor and shows the placeholder alone after the stream ends", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<SessionHarness onSend={onSend} />);
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("ship it"));
    await waitFor(() => expect(screen.getByRole("textbox").textContent).toBe(""));
    expect(screen.getByText(PLACEHOLDER)).toBeTruthy();
  });
});
