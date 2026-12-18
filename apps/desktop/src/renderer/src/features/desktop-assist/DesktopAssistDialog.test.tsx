// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "../../../../shared/contracts";
import type { DesktopAssistReply, DesktopAssistRequest } from "../../../../shared/desktop-assist";
import { Composer } from "../composer/Composer";
import { FakeRecognition } from "../dictation/testRecognition";
import { DesktopAssistDialog } from "./DesktopAssistDialog";
import { matchTargets } from "./targets";

const model = {
  id: "subq/subq-savant-1.4",
  name: "Savant",
  enabled: true,
  available: true,
} as ModelInfo;
const api = vi.fn(async (action: DesktopAssistRequest): Promise<DesktopAssistReply> => {
  switch (action.kind) {
    case "open":
      return { kind: "windows", items: ["Editor — Demo"] };
    case "inspect":
      return { kind: "controls", items: ["Abrir", "Salvar"] };
    case "suggest":
      return { kind: "suggestion", index: 2 };
    case "activate":
      return { kind: "activated" };
    case "close":
      return { kind: "cancelled" };
  }
});
const actions = () => api.mock.calls.map(([req]) => req.kind);
beforeEach(() => {
  Object.assign(window, { modus: { app: { platform: "linux" }, desktopAssist: api } });
  document.documentElement.lang = "pt-BR";
});
afterEach(() => {
  cleanup();
  api.mockClear();
  FakeRecognition.instances = [];
  Reflect.deleteProperty(window, "webkitSpeechRecognition");
  Reflect.deleteProperty(window, "modus");
  document.documentElement.lang = "en";
});
async function start() {
  const view = render(<DesktopAssistDialog onClose={vi.fn()} model={model} />);
  fireEvent.click(await screen.findByText("Editor — Demo"));
  await screen.findByText("Salvar");
  return view;
}
describe("Desktop Assist", () => {
  it("retains original indices when filtering by name, digits and spoken numbers", () => {
    const rows = ["Abrir", "Opções"];
    for (const query of [
      "opcoes",
      "clique no botão Opções",
      "clique em Opções",
      "clique dois.",
      "click 2",
      "click number two",
    ]) {
      expect(matchTargets(rows, query)).toEqual([{ index: 2, label: "Opções" }]);
    }
    expect(matchTargets(rows, "click 2 and 1")).toEqual([]);
  });
  it("opens from the composer without submitting chat or starting the microphone", async () => {
    const submit = vi.fn();
    Object.assign(window, { webkitSpeechRecognition: FakeRecognition });
    render(
      <Composer
        canSubmit
        contextItems={[]}
        cwd={undefined}
        workspaceId={undefined}
        model=""
        models={[]}
        onContextChange={vi.fn()}
        onSubmit={submit}
      />,
    );
    expect(actions()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Add files and sources" }));
    fireEvent.click(await screen.findByText("Assistente de desktop"));
    await screen.findByText("Editor — Demo");
    expect(actions()).toEqual(["open"]);
    expect(FakeRecognition.instances).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(actions()).toEqual(["open", "close"]));
    expect(submit).not.toHaveBeenCalled();
  });
  it("dictates into the local search and requires user selection", async () => {
    Object.assign(window, { webkitSpeechRecognition: FakeRecognition });
    await start();
    const mic = screen.getByTestId("composer-dictation-button");
    fireEvent.click(mic);
    act(() => FakeRecognition.latest().emit([{ transcript: "clique dois", isFinal: true }]));
    fireEvent.click(mic);
    expect(screen.queryByText("Abrir")).toBeNull();
    expect(actions()).toEqual(["open", "inspect"]);
    fireEvent.click(screen.getByText("Salvar"));
    await screen.findByText(/Ativação solicitada/);
    expect(api.mock.calls.at(-1)?.[0]).toMatchObject({ kind: "activate", index: 2 });
  });
  it("requires a second explicit step to share names, then only highlights the suggested choice", async () => {
    const view = await start();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "guardar o arquivo" } });
    fireEvent.click(screen.getByText("Buscar com IA"));
    expect(screen.getByText(model.id)).toBeTruthy();
    expect(screen.getByText("Salvar")).toBeTruthy();
    expect(actions()).toEqual(["open", "inspect"]);
    fireEvent.click(screen.getByText("Enviar e sugerir"));
    await screen.findByText("Sugestão");
    expect(screen.queryByText("Abrir")).toBeNull();
    expect(actions()).toEqual(["open", "inspect", "suggest"]);
    view.unmount();
    expect(actions().at(-1)).toBe("close");
  });
  it("shows setup help when the OS is unavailable", async () => {
    api.mockResolvedValueOnce({ kind: "unavailable" });
    document.documentElement.lang = "en";
    render(<DesktopAssistDialog onClose={vi.fn()} model={undefined} />);
    await screen.findByText(/Enable AT-SPI/);
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
