import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentUiLocale } from "./ui-language-controller";
import { createUiLanguageStore, UI_LANGUAGE_FILE_NAME } from "./ui-language-store";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "modus-ui-language-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("language store (userData/ui-language.json)", () => {
  it("defaults to English when missing, unreadable or unknown", () => {
    const dir = tempDir();
    expect(createUiLanguageStore(dir).read()).toBe("en");
    writeFileSync(join(dir, UI_LANGUAGE_FILE_NAME), "not json");
    expect(createUiLanguageStore(dir).read()).toBe("en");
    writeFileSync(join(dir, UI_LANGUAGE_FILE_NAME), '{"language":"fr-FR"}');
    expect(createUiLanguageStore(dir).read()).toBe("en");
  });

  it("keeps the preference file format consumed by the Rust plugin", () => {
    const dir = tempDir();
    createUiLanguageStore(dir).write("pt-BR");
    expect(readFileSync(join(dir, UI_LANGUAGE_FILE_NAME), "utf8")).toBe('{"language":"pt-BR"}\n');
    expect(createUiLanguageStore(dir).read()).toBe("pt-BR");
  });
});

describe("currentUiLocale", () => {
  it("reads the Rust-owned preference file for remaining Node services", () => {
    const dir = tempDir();
    writeFileSync(join(dir, UI_LANGUAGE_FILE_NAME), '{"language":"pt-BR"}');
    vi.spyOn(app, "getPath").mockReturnValue(dir);
    vi.spyOn(app, "getPreferredSystemLanguages").mockReturnValue(["en-US"]);

    expect(currentUiLocale()).toBe("pt-BR");
  });

  it("resolves System against the preferred OS languages", () => {
    const dir = tempDir();
    writeFileSync(join(dir, UI_LANGUAGE_FILE_NAME), '{"language":"system"}');
    vi.spyOn(app, "getPath").mockReturnValue(dir);
    vi.spyOn(app, "getPreferredSystemLanguages").mockReturnValue(["pt-PT"]);

    expect(currentUiLocale()).toBe("pt-PT");
  });
});
