// Pure helpers for the REV end-to-end Tier M lane — kept free of heavy imports
// (pi-coding-agent, electron-coupled productive modules) so tests can exercise
// them without the production chain.

import { execFileSync } from "node:child_process";
import { join } from "node:path";

export const RUN_PHASE_TIMEOUT_MS = 900_000;

export function parseE2eArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === "--check") {
      args.check = true;
      continue;
    }
    const value = argv[index + 1];
    if (!key.startsWith("--") || value === undefined) throw new Error(`invalid argument: ${key}`);
    args[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    index += 1;
  }
  return args;
}

export function runFixtureQa(fixtureDir) {
  const facts = {};
  for (const tree of ["baseline", "candidate"]) {
    try {
      execFileSync(process.execPath, [join(fixtureDir, tree, "run.mjs")], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      facts[tree] = { exitCode: 0, outcome: "pass" };
    } catch (error) {
      facts[tree] = {
        exitCode: typeof error.status === "number" ? error.status : null,
        outcome: "fail",
      };
    }
  }
  return facts;
}
