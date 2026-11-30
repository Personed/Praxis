import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("ships the DOOM iframe in English and updates it from the UI locale", () => {
  const html = readFileSync(new URL("../../../doom.html", import.meta.url), "utf8");
  const entry = readFileSync(new URL("./game-entry.ts", import.meta.url), "utf8");

  expect(html).toContain('<html lang="en">');
  expect(html).toContain("Click to play");
  expect(html).not.toContain("Clique para jogar");
  expect(entry).toContain("modus-doom-locale");
  expect(entry).toContain('doomText("doom.clickToContinue", locale)');
  expect(entry).toContain('doomText("doom.loading", locale)');
});
