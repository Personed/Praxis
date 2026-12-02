// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Composer } from "./Composer";

afterEach(() => {
  cleanup();
  document.documentElement.lang = "";
});

function renderComposer() {
  return render(
    <Composer
      canSubmit
      contextItems={[]}
      cwd={undefined}
      isRunning={false}
      model=""
      models={[]}
      onContextChange={vi.fn()}
      onModeChange={vi.fn()}
      onSubmit={vi.fn()}
      workspaceId={undefined}
    />,
  );
}

describe("Composer copy follows the app language", () => {
  it("localizes the placeholder, mode pill and dictation tooltip in pt-BR", () => {
    document.documentElement.lang = "pt-BR";
    renderComposer();
    expect(screen.getByText("O que você vai construir com o Praxis?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mudar modo (atual: Construir)" })).toBeTruthy();
    expect(screen.getByTestId("composer-dictation-button").getAttribute("title")).toBe(
      "O ditado está indisponível: este ambiente não tem reconhecimento de fala.",
    );
  });

  it("keeps English as the default", () => {
    renderComposer();
    expect(screen.getByText("What will you build with Praxis?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change mode, currently Build" })).toBeTruthy();
  });
});
