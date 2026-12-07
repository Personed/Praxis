import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  "select-rev003-probe-experiment-env.sh",
);

function run(input) {
  try {
    const stdout = execFileSync("bash", [script, input], { encoding: "utf8" });
    return { exit: 0, stdout };
  } catch (error) {
    return { exit: error.status, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
  }
}

test("empty input is the baseline and applies nothing", () => {
  expect(run("")).toEqual({ exit: 0, stdout: "" });
});

test("valid single assignment is applied exactly", () => {
  const result = run("LIBGL_ALWAYS_SOFTWARE=1");
  expect(result.exit).toBe(0);
  expect(result.stdout).toBe("LIBGL_ALWAYS_SOFTWARE=1");
});

test("valid multi assignments are applied in order", () => {
  const input = "LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1";
  const result = run(input);
  expect(result.exit).toBe(0);
  expect(result.stdout).toBe(input);
});

test("newline input fails closed and is never partially applied", () => {
  const result = run("LIBGL_ALWAYS_SOFTWARE=1\nWEBKIT_DISABLE_DMABUF_RENDERER=1");
  expect(result.exit).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("unsupported whitespace");
});

test("tab input fails closed and is never partially applied", () => {
  const result = run("LIBGL_ALWAYS_SOFTWARE=1\tWEBKIT_DISABLE_DMABUF_RENDERER=1");
  expect(result.exit).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("unsupported whitespace");
});

test("carriage-return input fails closed", () => {
  const result = run("LIBGL_ALWAYS_SOFTWARE=1\r");
  expect(result.exit).toBe(1);
  expect(result.stdout).toBe("");
});

test("repeated, leading or trailing spaces fail closed", () => {
  for (const input of [
    "LIBGL_ALWAYS_SOFTWARE=1  WEBKIT_DISABLE_DMABUF_RENDERER=1",
    " LIBGL_ALWAYS_SOFTWARE=1",
    "LIBGL_ALWAYS_SOFTWARE=1 ",
  ]) {
    const result = run(input);
    expect(result.exit).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("spaces");
  }
});

test("variables outside the allowlist fail closed with nothing applied", () => {
  const result = run("LD_PRELOAD=/tmp/evil.so");
  expect(result.exit).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("outside the controlled allowlist");
});

test("a valid-then-invalid sequence applies nothing", () => {
  const result = run("LIBGL_ALWAYS_SOFTWARE=1 UNSAFE_VARIABLE=1");
  expect(result.exit).toBe(1);
  expect(result.stdout).toBe("");
});
