import assert from "node:assert/strict";

import { expect, test } from "vitest";

import {
  classifyModusAptSearch,
  validateUbuntuAptNamespace,
} from "./verify-modus-package-namespace.mjs";

test("apt classification distinguishes exact modus from near matches", () => {
  const result = classifyModusAptSearch(
    "modus - exact collision\nelpa-modus-themes - themes\nmodus-extra - near\n",
  );
  expect(result.exact).toBe(true);
  expect(result.preferredNearMatch).toBe("elpa-modus-themes");
});

test("ubuntu validation accepts exact absence with a real near-match control", () => {
  const logs = [];
  validateUbuntuAptNamespace(
    () => "elpa-modus-themes - themes\nmodus-extra - near\n",
    (line) => logs.push(line),
  );
  assert.match(logs[0], /near-match elpa-modus-themes observed/);
});

test("ubuntu validation rejects an exact package collision", () => {
  assert.throws(
    () =>
      validateUbuntuAptNamespace(
        () => "modus - exact collision\n",
        () => {},
      ),
    /exact modus package/,
  );
});

test("ubuntu validation uses apt vacuity and synthetic controls without real near-match", () => {
  const logs = [];
  validateUbuntuAptNamespace(
    (pattern) => (pattern === "^apt$" ? "apt - package manager\n" : ""),
    (line) => logs.push(line),
  );
  assert.match(logs[0], /synthetic near-match classification verified/);
});
