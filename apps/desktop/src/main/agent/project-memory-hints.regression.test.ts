import { describe, expect, it } from "vitest";
import { turnMemoryHints } from "./project-memory-hints";

describe("memory hints from a turn", () => {
  const cwd = process.cwd();
  it("keeps bracketed segments and quoted paths intact", () => {
    expect(
      turnMemoryHints(
        undefined,
        cwd,
        'Revise `src/routes/[id]/page.tsx`, `docs/guia de uso.md`, "test fixtures/á β.ts" e src/[slug]/index.ts.',
      ).paths,
    ).toEqual([
      "src/routes/[id]/page.tsx",
      "docs/guia de uso.md",
      "test fixtures/á β.ts",
      "src/[slug]/index.ts",
    ]);
  });
  it("reserves the path budget for files, retaining an attachment and function references", () => {
    const prices = Array.from({ length: 40 }, (_, i) => `0.${i}`);
    const request = [
      ...prices,
      "0.1.45",
      "v22.22.3",
      "0.75",
      "src/calculo.ts",
      "a.1.ts",
      "\x60calcular()\x60",
    ].join(" ");
    expect(turnMemoryHints([{ type: "file", path: "anexo.ts" }], cwd, request)).toEqual({
      paths: ["anexo.ts", "src/calculo.ts", "a.1.ts"],
      symbols: ["calcular"],
    });
  });
  it("honors attachment precedence and both independent limits", () => {
    const lines = Array.from({ length: 50 }, (_, i) => `src/f${i}.ts \x60fn${i}()\x60`);
    const hints = turnMemoryHints([{ type: "file", path: "first.ts" }], cwd, lines.join(" "));
    expect(hints.paths).toEqual([
      "first.ts",
      ...Array.from({ length: 31 }, (_, i) => `src/f${i}.ts`),
    ]);
    expect(hints.symbols).toEqual(Array.from({ length: 32 }, (_, i) => `fn${i}`));
  });
  it("ignores URLs, prose, absolute and parent paths", () => {
    const query =
      "https://example.org/app.ts /tmp/file.ts ../a.ts C:\\other\\file.ts `hello world` `../not here.ts` ./docs/readme.md";
    expect(turnMemoryHints(undefined, cwd, query).paths).toEqual(["docs/readme.md"]);
  });
});
