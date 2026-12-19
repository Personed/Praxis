import { describe, expect, it } from "vitest";
import { matchTargets } from "./targets";

describe("Desktop Assist numeric and spoken selection", () => {
  const items = ["Cancelar", "Opções", "Salvar projeto 2026"];
  it.each([
    "clique no botão 0",
    "#0",
    "-1",
    "clique 4",
    "9007199254740992",
    "click number 2026",
  ])("keeps an invalid selector out of label search: %s", (query) => {
    expect(matchTargets(items, query)).toEqual([]);
  });
  it.each([
    "clique no botão número dois",
    "click button number two",
    "clique dois.",
    "# 2",
    "clique em opcoes",
  ])("resolves the original position for %s", (query) => {
    expect(matchTargets(items, query)).toEqual([{ label: "Opções", index: 2 }]);
  });
  it("keeps ambiguous name searches and labels containing digits", () => {
    expect(matchTargets([...items, "Salvar como"], "Salvar").map((r) => r.index)).toEqual([3, 4]);
    expect(matchTargets(items, "projeto 2026")).toEqual([
      { label: "Salvar projeto 2026", index: 3 },
    ]);
  });
});
