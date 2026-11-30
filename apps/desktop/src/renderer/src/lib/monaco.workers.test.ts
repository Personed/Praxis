import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("routes monaco language-service labels to matching workers", () => {
  const source = readFileSync(new URL("./monaco.ts", import.meta.url), "utf8");

  for (const worker of ["css.worker.js", "html.worker.js", "json.worker.js", "ts.worker.js"]) {
    expect(source).toContain(worker);
  }
  for (const label of ["typescript", "javascript", "html", "css", "scss", "less", "json"]) {
    expect(source).toContain(`"${label}"`);
  }
  expect(source).toMatch(/getWorker: \(_workerId: string, label: string\)/);
});
