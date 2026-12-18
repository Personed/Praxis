import { createHash } from "node:crypto";
import {
  accessSync,
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";
import { dirname, join, parse, resolve, sep } from "node:path";
import type { HarnessTaskCheckKind } from "../../../shared/contracts";
import {
  controlledNpmScriptShell,
  isNpmWorkspaceName,
  parseControlledNpmCheck,
} from "../../terminal/agent-command-policy";
import { coversChangedPaths, evidencePaths, safePath } from "./qa-scope";

export type VerificationEvidenceStatus =
  | "passed"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "skipped"
  | "missing"
  | "unavailable"
  | "user_confirmed";

export type AutoQAStatus = VerificationEvidenceStatus | "not_required";

export type HarnessEvidenceRef = {
  id?: string;
  kind: string;
  status: VerificationEvidenceStatus;
  runId?: string;
  eventId?: string;
  revision?: string;
  paths?: string[];
  label: string;
  checkName?: HarnessTaskCheckKind;
};

type ToolEventBase = {
  sessionId: string;
  runId: string;
  toolCallId: string;
  toolName: string;
  checkName?: string;
  command?: string;
  paths?: string[];
  fullProject?: boolean;
  mutatesSource?: boolean;
  allowsNoTests?: boolean;
  revision?: string;
  workspaceRevision?: string;
};

export type RecognizedCheckName = "tests" | "typecheck" | "lint" | "build";

/** Internal-only completion-boundary test facts; never raw command output. */
export const QA_CHECK_OUTPUT_METADATA_FIELD = "__qaCheckOutputMetadata";
export type QACheckOutputCapture =
  | "complete"
  | "truncated"
  | "spilled-preview"
  | "incremental"
  | "absent"
  | "unsupported"
  | "unknown";
export type QATestOutputParser =
  | "js-test-summary-v1"
  | "cargo-test-summary-v1"
  | "pytest-test-summary-v1"
  | "go-test-json-v1";
export type QACheckOutputMetadata = {
  version: 1;
  parser: QATestOutputParser;
  capture: QACheckOutputCapture;
  facts?: {
    zeroTestsIndicator?: true;
    skippedOnlyIndicator?: true;
    positiveExecution?: true;
  };
};
export type RecognizedCheckInvocation = {
  checkName: RecognizedCheckName;
  fullProject: boolean;
  paths?: string[];
  workspace?: string;
  mutatesSource?: boolean;
  allowsNoTests?: boolean;
  packageConfigDigest?: string;
  outputParser?: QATestOutputParser;
};

export type RunQAEvent =
  | (ToolEventBase & { type: "tool.started"; eventId: string })
  | (ToolEventBase & {
      type: "tool.ended";
      eventId?: string;
      packageConfigDigest?: string;
      checkConfigStable?: boolean;
      sourceStable?: boolean;
      exitCode?: number;
      error?: boolean;
      aborted?: boolean;
      timedOut?: boolean;
      skipped?: boolean;
      outputMetadata?: QACheckOutputMetadata;
    })
  | {
      type: "check.confirmed";
      sessionId: string;
      runId: string;
      eventId: string;
      checkName: string;
      paths?: string[];
      revision?: string;
    };

export type SummarizeRunQAInput = {
  sessionId: string;
  runId: string;
  changedPaths: string[];
  requiredChecks: string[];
  events: RunQAEvent[];
};

export type HarnessQAResult = {
  required: boolean;
  status: AutoQAStatus;
  reasonCode: string;
  evidence: HarnessEvidenceRef[];
  sourceFingerprint?: string;
};

const MAX_EVENTS = 500;
const MAX_EVIDENCE = 20;
const CHECK_LABELS: Record<string, { label: string; aliases: string[] }> = {
  tests: { label: "Tests", aliases: ["test", "tests", "unit tests", "vitest", "jest", "npm test"] },
  typecheck: { label: "Typecheck", aliases: ["typecheck", "type check", "tsc", "typescript"] },
  lint: { label: "Lint", aliases: ["lint", "eslint", "biome"] },
  build: { label: "Build", aliases: ["build", "compile", "compilation"] },
};

function normalized(value: string): string {
  return value.trim().toLowerCase().replace(/\\/g, "/").replace(/^\.\//, "");
}

function checkKey(identity: string | undefined): RecognizedCheckName | undefined {
  if (!identity) return undefined;
  const candidate = normalized(identity);
  for (const [key, check] of Object.entries(CHECK_LABELS)) {
    if (check.aliases.includes(candidate)) return key as RecognizedCheckName;
  }
  return undefined;
}

const CHECK_SCRIPTS: Record<string, RecognizedCheckName> = {
  test: "tests",
  typecheck: "typecheck",
  lint: "lint",
  build: "build",
};
const SHELL_EXPANSION_CHARACTERS = [..."$`*?[]{}()~"];

function permitsNoTests(token: string): boolean {
  const match = /^--(?:passwithnotests|pass-with-no-tests)(?:=(true|false))?$/i.exec(token);
  return match !== null && match[1]?.toLowerCase() !== "false";
}

const ANSI_CSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, "g");

function stripAnsi(output: string | undefined): string | undefined {
  return output?.replace(ANSI_CSI_PATTERN, "");
}

function indicatesSkippedOnlyTests(output: string | undefined): boolean {
  output = stripAnsi(output);
  if (!output) return false;
  const jestSummary = /(?:^|\n)\s*tests:\s*([^\n]*)/i.exec(output)?.[1];
  const jestExecuted = jestSummary
    ? [...jestSummary.matchAll(/(\d+)\s+(?:passed|failed)\b/gi)].reduce(
        (total, match) => total + Number(match[1]),
        0,
      )
    : 0;
  if (jestSummary && jestExecuted === 0 && /\d+\s+(?:skipped|todo)\b/i.test(jestSummary)) {
    return true;
  }
  if (
    /\btests\s+\d+\s+(?:skipped|todo)\b/i.test(output) &&
    !/\btests\s+[1-9]\d*\s+(?:passed|failed)\b/i.test(output)
  ) {
    return true;
  }
  return (
    /^\s*[1-9]\d*\s+(?:pending|skipped)\b/im.test(output) &&
    !/^\s*[1-9]\d*\s+(?:passing|failing)\b/im.test(output)
  );
}

function indicatesZeroTests(output: string | undefined): boolean {
  output = stripAnsi(output);
  if (!output) return false;
  if (indicatesSkippedOnlyTests(output)) return true;
  return (
    /\bno test(?:s| files)?\s+(?:found|ran|executed)\b/i.test(output) ||
    /\b0\s+tests?\s+(?:run|ran|executed|passed)\b/i.test(output) ||
    /\btests\s+0\s+(?:passed|failed|skipped|todo)\b/i.test(output) ||
    /(?:^|\n)\s*tests:\s*[^\n]*\b0\s+total\b/i.test(output) ||
    /^\s*0\s+passing\b/im.test(output)
  );
}

function hasPositiveTestExecution(output: string | undefined): boolean {
  output = stripAnsi(output);
  if (!output) return false;
  const jestSummary = /(?:^|\n)\s*tests:\s*([^\n]*)/i.exec(output)?.[1];
  if (jestSummary) {
    const executed = [...jestSummary.matchAll(/(\d+)\s+(?:passed|failed)\b/gi)].reduce(
      (total, match) => total + Number(match[1]),
      0,
    );
    if (executed > 0) return true;
  }
  const countPatterns = [
    /\btests\s+(\d+)\s+(?:passed|failed)\b/i,
    /^\s*(\d+)\s+(?:passing|failing)\b/im,
    /\b(\d+)\s+tests?\s+(?:ran|executed|passed|failed)\b/i,
  ];
  return countPatterns.some((pattern) => {
    const count = Number(pattern.exec(output)?.[1] ?? 0);
    return count > 0;
  });
}

export function extractShellToolOutputForQA(input: {
  toolName: string;
  content?: readonly unknown[];
  details?: unknown;
}): { capture: QACheckOutputCapture; output?: string } {
  const textBlocks = Array.isArray(input.content)
    ? input.content.filter(
        (block): block is { type: string; text: string } =>
          !!block &&
          typeof block === "object" &&
          (block as { type?: unknown }).type === "text" &&
          typeof (block as { text?: unknown }).text === "string",
      )
    : [];
  const text = textBlocks.length === 1 ? textBlocks[0]?.text : undefined;

  if (input.toolName === "terminal_run") {
    const details =
      input.details && typeof input.details === "object" && !Array.isArray(input.details)
        ? (input.details as Record<string, unknown>)
        : undefined;
    if (typeof details?.output !== "string") return { capture: "absent" };
    if (details.truncated === true) return { capture: "truncated" };
    return { capture: "complete", output: details.output };
  }

  if (input.toolName !== "bash") return { capture: "unsupported" };
  if (textBlocks.length !== 1 || text === undefined) return { capture: "absent" };
  if (text.startsWith("[Large output spilled:")) return { capture: "spilled-preview" };
  const details =
    input.details && typeof input.details === "object" && !Array.isArray(input.details)
      ? (input.details as Record<string, unknown>)
      : undefined;
  const truncation =
    details?.truncation &&
    typeof details.truncation === "object" &&
    !Array.isArray(details.truncation)
      ? (details.truncation as Record<string, unknown>)
      : undefined;
  if (truncation?.truncated === true) return { capture: "truncated" };
  return { capture: "complete", output: text };
}

export function createJsTestOutputMetadata(
  capture: QACheckOutputCapture,
  output: string | undefined,
): QACheckOutputMetadata {
  const metadata: QACheckOutputMetadata = {
    version: 1,
    parser: "js-test-summary-v1",
    capture,
  };
  if (capture !== "complete" || output === undefined) return metadata;
  const zeroTests = indicatesZeroTests(output);
  const positiveExecution = hasPositiveTestExecution(output);
  const facts: NonNullable<QACheckOutputMetadata["facts"]> = {};
  const skippedOnly = indicatesSkippedOnlyTests(output);
  if (zeroTests && !skippedOnly) facts.zeroTestsIndicator = true;
  if (skippedOnly) facts.skippedOnlyIndicator = true;
  if (positiveExecution) facts.positiveExecution = true;
  if (zeroTests || positiveExecution) metadata.facts = facts;
  return metadata;
}

export function captureJsTestOutputMetadata(input: {
  toolName: string;
  content?: readonly unknown[];
  details?: unknown;
}): QACheckOutputMetadata {
  const extracted = extractShellToolOutputForQA(input);
  return createJsTestOutputMetadata(extracted.capture, extracted.output);
}

/** Aggregate cargo's per-binary `test result:` summary lines without retaining raw output. */
export function createCargoTestOutputMetadata(
  capture: QACheckOutputCapture,
  output: string | undefined,
): QACheckOutputMetadata {
  const metadata: QACheckOutputMetadata = {
    version: 1,
    parser: "cargo-test-summary-v1",
    capture,
  };
  if (capture !== "complete" || output === undefined) return metadata;
  const stripped = stripAnsi(output) ?? "";
  let resultLines = 0;
  let passed = 0;
  let failed = 0;
  let ignored = 0;
  for (const match of stripped.matchAll(
    /^test result: (?:ok|FAILED)\.\s+(\d+) passed;\s+(\d+) failed;\s+(\d+) ignored;/gim,
  )) {
    resultLines += 1;
    passed += Number(match[1]);
    failed += Number(match[2]);
    ignored += Number(match[3]);
  }
  if (resultLines === 0) return metadata;
  const facts: NonNullable<QACheckOutputMetadata["facts"]> = {};
  const executed = passed + failed;
  if (executed > 0) {
    facts.positiveExecution = true;
  } else if (ignored > 0) {
    facts.skippedOnlyIndicator = true;
  } else {
    facts.zeroTestsIndicator = true;
  }
  metadata.facts = facts;
  return metadata;
}

export function captureCargoTestOutputMetadata(input: {
  toolName: string;
  content?: readonly unknown[];
  details?: unknown;
}): QACheckOutputMetadata {
  const extracted = extractShellToolOutputForQA(input);
  return createCargoTestOutputMetadata(extracted.capture, extracted.output);
}

function pytestSummaryLine(output: string): string | undefined {
  const lines = stripAnsi(output)?.replace(/\r/g, "\n").split("\n") ?? [];
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim() ?? "";
    const match = /^=+\s*(.*?)\s+in\s+\d+(?:\.\d+)?s\s*=+$/.exec(line);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

/** Interpret pytest's final summary line without retaining raw command output. */
export function createPytestTestOutputMetadata(
  capture: QACheckOutputCapture,
  output: string | undefined,
): QACheckOutputMetadata {
  const metadata: QACheckOutputMetadata = {
    version: 1,
    parser: "pytest-test-summary-v1",
    capture,
  };
  if (capture !== "complete" || output === undefined) return metadata;
  const summary = pytestSummaryLine(output);
  if (!summary) {
    metadata.facts = { zeroTestsIndicator: true };
    return metadata;
  }
  const count = (kind: string): number =>
    Number(new RegExp(`(?:^|[^a-z])(\\d+)\\s+${kind}\\b`, "i").exec(summary)?.[1] ?? 0);
  const passed = count("passed");
  const failed = count("failed");
  const skipped = count("skipped");
  const xfailed = count("xfailed");
  const xpassed = count("xpassed");
  const errors = count("errors?");
  const facts: NonNullable<QACheckOutputMetadata["facts"]> = {};
  if (/\bno tests ran\b/i.test(summary)) {
    facts.zeroTestsIndicator = true;
  } else if (passed + failed + xfailed + xpassed + errors > 0) {
    facts.positiveExecution = true;
  } else if (skipped > 0) {
    facts.skippedOnlyIndicator = true;
  } else {
    facts.zeroTestsIndicator = true;
  }
  metadata.facts = facts;
  return metadata;
}

export function capturePytestTestOutputMetadata(input: {
  toolName: string;
  content?: readonly unknown[];
  details?: unknown;
}): QACheckOutputMetadata {
  const extracted = extractShellToolOutputForQA(input);
  return createPytestTestOutputMetadata(extracted.capture, extracted.output);
}

function goTestJsonEvent(line: string): Record<string, unknown> | undefined {
  try {
    const event: unknown = JSON.parse(line);
    if (!event || typeof event !== "object" || Array.isArray(event)) return undefined;
    const record = event as Record<string, unknown>;
    return typeof record.Action === "string" ? record : undefined;
  } catch {
    return undefined;
  }
}

/** Validate Go test JSON lines and count terminal test facts without retaining raw output. */
export function createGoTestOutputMetadata(
  capture: QACheckOutputCapture,
  output: string | undefined,
): QACheckOutputMetadata {
  const metadata: QACheckOutputMetadata = {
    version: 1,
    parser: "go-test-json-v1",
    capture,
  };
  if (capture !== "complete" || output === undefined) return metadata;
  const zeroFacts = (): NonNullable<QACheckOutputMetadata["facts"]> => ({
    zeroTestsIndicator: true,
  });
  const lines = (stripAnsi(output) ?? "")
    .replace(/\r/g, "\n")
    .split("\n")
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    metadata.facts = zeroFacts();
    return metadata;
  }
  const packageStates = new Map<string, "started" | "finished">();
  const testStates = new Map<string, "running" | "finished">();
  let executed = 0;
  let skipped = 0;
  let valid = true;
  for (const line of lines) {
    const event = goTestJsonEvent(line.trim());
    if (!event) {
      valid = false;
      break;
    }
    const action = event.Action;
    const packageName = typeof event.Package === "string" ? event.Package : undefined;
    const testName = typeof event.Test === "string" && event.Test ? event.Test : undefined;
    if (!packageName) continue;
    if (!testName) {
      if (action === "start") {
        if (packageStates.has(packageName)) {
          valid = false;
          break;
        }
        packageStates.set(packageName, "started");
      } else if (action === "pass" || action === "fail" || action === "skip") {
        if (packageStates.get(packageName) !== "started") {
          valid = false;
          break;
        }
        packageStates.set(packageName, "finished");
      }
      continue;
    }
    const key = `${packageName}\0${testName}`;
    if (action === "run") {
      if (testStates.has(key)) {
        valid = false;
        break;
      }
      testStates.set(key, "running");
    } else if (action === "pass" || action === "fail" || action === "skip") {
      if (testStates.get(key) !== "running") {
        valid = false;
        break;
      }
      testStates.set(key, "finished");
      if (action === "skip") skipped += 1;
      else executed += 1;
    }
  }
  if (
    !valid ||
    packageStates.size === 0 ||
    [...packageStates.values()].some((state) => state !== "finished") ||
    [...testStates.values()].some((state) => state !== "finished")
  ) {
    metadata.facts = zeroFacts();
    return metadata;
  }
  if (executed > 0) metadata.facts = { positiveExecution: true };
  else if (skipped > 0) metadata.facts = { skippedOnlyIndicator: true };
  else metadata.facts = zeroFacts();
  return metadata;
}

export function captureGoTestOutputMetadata(input: {
  toolName: string;
  content?: readonly unknown[];
  details?: unknown;
}): QACheckOutputMetadata {
  const extracted = extractShellToolOutputForQA(input);
  return createGoTestOutputMetadata(extracted.capture, extracted.output);
}

export function captureTestOutputMetadata(
  parser: QATestOutputParser,
  input: {
    toolName: string;
    content?: readonly unknown[];
    details?: unknown;
  },
): QACheckOutputMetadata {
  if (parser === "cargo-test-summary-v1") return captureCargoTestOutputMetadata(input);
  if (parser === "pytest-test-summary-v1") return capturePytestTestOutputMetadata(input);
  if (parser === "go-test-json-v1") return captureGoTestOutputMetadata(input);
  return captureJsTestOutputMetadata(input);
}

/** Bounded literal paths and single-level trailing stars. Unsupported npm
 * patterns (including exclusions) make coverage unknown for this invocation. */
export function declaredPackageDirectories(cwd: string, workspaces: unknown): string[] | undefined {
  const patterns = Array.isArray(workspaces)
    ? workspaces
    : workspaces && typeof workspaces === "object"
      ? (workspaces as { packages?: unknown }).packages
      : undefined;
  if (!Array.isArray(patterns) || !patterns.length || patterns.length > 64) return undefined;
  const directories = new Set<string>();
  const base = realpathSync(cwd);
  const literal = /^[a-zA-Z0-9_@-][a-zA-Z0-9_.@-]*$/;
  const check = (path: string) => {
    const dir = join(base, path);
    if (realpathSync(dir) !== dir || !lstatSync(dir).isDirectory())
      throw new Error("Ambiguous workspace directory");
  };
  for (const pattern of patterns) {
    if (typeof pattern !== "string" || pattern.length > 240) return undefined;
    const parts = pattern.replace(/^\.\//, "").replace(/\/$/, "").split("/");
    const wildcard = parts.at(-1) === "*";
    if (wildcard) parts.pop();
    if (parts.some((part) => !literal.test(part) || part === "node_modules")) return undefined;
    const container = parts.join("/");
    check(container);
    if (wildcard) {
      const entries = readdirSync(join(base, container), { withFileTypes: true });
      if (entries.length > 512) return undefined;
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        if (entry.isSymbolicLink()) return undefined;
        if (!entry.isDirectory()) continue;
        if (!literal.test(entry.name)) return undefined;
        const path = container ? `${container}/${entry.name}` : entry.name;
        check(path);
        directories.add(path);
      }
    } else directories.add(container);
    if (directories.size > 128) return undefined;
  }
  return [...directories].sort();
}

/** Resolve npm script bodies only from the root manifest or an explicitly trusted workspace. */
export function resolvePackageCheckScript(
  cwd: string,
  packageName: string | undefined,
  scriptName: string,
): { body: string; configDigest: string; workspaceRoot?: string } | undefined {
  const artifactDirectories = new Set<string>();
  const artifactContainers = new Set<string>();
  const entryMayBeRenamed = (path: string, entry: BigIntStats): boolean => {
    if (dirname(path) === path) return false;
    const uid = process.getuid?.();
    // Without uid/ACL ownership, permission changes cannot be ruled out safely.
    if (uid === undefined) return true;
    const parent = dirname(path);
    try {
      const parentEntry = statSync(parent, { bigint: true });
      if (uid === 0 || (uid !== undefined && parentEntry.uid === BigInt(uid))) return true;
      accessSync(parent, constants.W_OK | constants.X_OK);
      // Sticky parents allow removal only to root, the parent owner or the entry owner.
      return (
        uid === undefined ||
        uid === 0 ||
        (parentEntry.mode & 0o1000n) === 0n ||
        parentEntry.uid === BigInt(uid) ||
        entry.uid === BigInt(uid)
      );
    } catch (error) {
      if (["EACCES", "EPERM", "EROFS"].includes((error as NodeJS.ErrnoException).code ?? "")) {
        return false;
      }
      throw error;
    }
  };
  const addArtifactDirectory = (path: string): void => {
    const resolved = realpathSync(path);
    artifactDirectories.add(resolved);
    if (entryMayBeRenamed(resolved, statSync(resolved, { bigint: true }))) {
      // The parent must detect leaf replacement even when the parent itself is protected.
      artifactContainers.add(dirname(resolved));
    }
  };
  try {
    addArtifactDirectory(cwd);
  } catch {
    return undefined;
  }
  const directoryNeedsMetadata = (path: string, entry: BigIntStats): boolean => {
    if (artifactContainers.has(path)) return true;
    if (artifactDirectories.has(path)) return false;
    const uid = process.getuid?.();
    // Owners can chmod a protected ancestor, temporarily enabling descendant replacement.
    return (
      uid === undefined ||
      uid === 0 ||
      (uid !== undefined && entry.uid === BigInt(uid)) ||
      entryMayBeRenamed(path, entry)
    );
  };
  const entryIdentity = (entry: BigIntStats, path: string): string[] => {
    if (entry.isDirectory() && !directoryNeedsMetadata(realpathSync(path), entry)) {
      return [entry.dev, entry.ino].map(String);
    }
    return [entry.dev, entry.ino, entry.size, entry.mtimeNs, entry.ctimeNs].map(String);
  };
  // Observe every directory and link used to resolve the path, including link targets.
  // Renameable/owned ancestors include metadata; artifact roots/protected globals use dev/ino.
  const resolutionEntries = (path: string): unknown[] => {
    let resolved = parse(resolve(path)).root;
    let remaining = resolve(path).slice(resolved.length).split(sep).filter(Boolean);
    const root = lstatSync(resolved, { bigint: true });
    const entries: unknown[] = [
      {
        type: "directory",
        entry: entryIdentity(root, resolved),
      },
    ];
    let linkCount = 0;
    while (remaining.length > 0) {
      const component = remaining.shift();
      if (!component) continue;
      const candidate = join(resolved, component);
      const entry = lstatSync(candidate, { bigint: true });
      if (entry.isSymbolicLink()) {
        if (++linkCount > 40) throw new Error("Too many links in manifest resolution.");
        const destination = readlinkSync(candidate);
        entries.push({
          type: "symlink",
          entry: [entry.dev, entry.ino, entry.size, entry.mtimeNs, entry.ctimeNs].map(String),
          destination,
        });
        const target = resolve(dirname(candidate), destination);
        resolved = parse(target).root;
        remaining = [...target.slice(resolved.length).split(sep).filter(Boolean), ...remaining];
      } else {
        if (entry.isDirectory()) {
          entries.push({
            type: "directory",
            entry: entryIdentity(entry, candidate),
          });
        }
        resolved = candidate;
      }
    }
    return entries;
  };
  const manifestIdentity = (path: string): string | undefined => {
    try {
      const entry = lstatSync(path, { bigint: true });
      const target = statSync(path, { bigint: true });
      return JSON.stringify({
        entry: entryIdentity(entry, path),
        target: entryIdentity(target, path),
        link: entry.isSymbolicLink() ? readlinkSync(path) : null,
        resolutionEntries: resolutionEntries(path),
      });
    } catch {
      return undefined;
    }
  };
  const readManifest = (
    path: string,
  ): { value: Record<string, unknown>; identity: string } | undefined => {
    let fd: number | undefined;
    try {
      const before = manifestIdentity(path);
      if (!before || !statSync(path).isFile()) return undefined;
      fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
      const fileIdentity = () => {
        const stat = fstatSync(fd as number, { bigint: true });
        return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
      };
      const openedEntry = fstatSync(fd);
      if (!openedEntry.isFile() || openedEntry.size > 256 * 1024) return undefined;
      const opened = JSON.stringify(fileIdentity());
      if (opened !== JSON.stringify(JSON.parse(before).target)) return undefined;
      const text = readFileSync(fd, "utf8");
      if (Buffer.byteLength(text, "utf8") > 256 * 1024) return undefined;
      if (opened !== JSON.stringify(fileIdentity()) || before !== manifestIdentity(path)) {
        return undefined;
      }
      const value = JSON.parse(text) as Record<string, unknown>;
      return value && typeof value === "object" && !Array.isArray(value)
        ? { value, identity: before }
        : undefined;
    } catch {
      return undefined;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  };
  const rootManifestPath = join(cwd, "package.json");
  // Cwd itself permits artifacts; its observed ancestors detect directory replacement.
  let cwdIdentity = manifestIdentity(cwd);
  const rootSnapshot = readManifest(rootManifestPath);
  if (!rootSnapshot || !cwdIdentity) return undefined;
  const root = rootSnapshot.value;
  let rootIdentity = rootSnapshot.identity;
  let manifest = root;
  let manifestPath = rootManifestPath;
  let checkManifestIdentity = rootIdentity;
  let workspaceContainerIdentity: string | null | undefined = null;
  let workspaceRoot: string | undefined;
  let workspaceSelection: [string, string][] | undefined;
  if (packageName) {
    if (!isNpmWorkspaceName(packageName)) return undefined;
    try {
      const dirs = declaredPackageDirectories(cwd, root.workspaces);
      if (!dirs) return undefined;
      // For a top-level package the root is also its parent. Observe that
      // directory for replacement before reading any candidate manifests.
      if (dirs.some((dir) => dirname(dir) === ".")) {
        artifactContainers.add(realpathSync(cwd));
        cwdIdentity = manifestIdentity(cwd);
        const confirmed = readManifest(rootManifestPath);
        if (!confirmed || !cwdIdentity || JSON.stringify(confirmed.value) !== JSON.stringify(root))
          return undefined;
        rootIdentity = confirmed.identity;
      }
      const snapshots = new Map<string, string>();
      for (const dir of dirs) {
        const path = join(cwd, dir, "package.json");
        let entry: Stats;
        try {
          entry = lstatSync(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          return undefined;
        }
        if (entry.isSymbolicLink()) {
          if (!realpathSync(path).startsWith(realpathSync(cwd) + sep) || !statSync(path).isFile())
            return undefined;
        } else if (!entry.isFile()) return undefined;
        const snapshot = readManifest(path);
        if (!snapshot) return undefined;
        snapshots.set(path, snapshot.identity);
        if (snapshot.value.name === packageName) {
          if (workspaceRoot) return undefined;
          workspaceRoot = dir;
        } else if (dir === packageName || dir.startsWith(`${packageName}/`)) return undefined;
      }
      if (!workspaceRoot) return undefined;
      for (const [path, identity] of snapshots) {
        if (manifestIdentity(path) !== identity) return undefined;
      }
      // Bind sibling name selection as well as the selected script. A second
      // package renamed to this name mid-check must invalidate evidence.
      const selectedPath = join(cwd, workspaceRoot, "package.json");
      workspaceSelection = [...snapshots].filter(([path]) => path !== selectedPath);
      addArtifactDirectory(join(cwd, workspaceRoot));
    } catch {
      return undefined;
    }
    // Keep the trusted workspace container in the final coherent-read revalidation.
    workspaceContainerIdentity = manifestIdentity(join(cwd, dirname(workspaceRoot)));
    if (!workspaceContainerIdentity) return undefined;
    manifestPath = join(cwd, workspaceRoot, "package.json");
    const workspaceSnapshot = readManifest(manifestPath);
    if (!workspaceSnapshot) return undefined;
    manifest = workspaceSnapshot.value;
    checkManifestIdentity = workspaceSnapshot.identity;
    if (manifest.name !== packageName) return undefined;
  }
  // Reject mixed snapshots if any relevant resolution changed during these reads.
  if (
    rootIdentity !== manifestIdentity(rootManifestPath) ||
    checkManifestIdentity !== manifestIdentity(manifestPath) ||
    cwdIdentity !== manifestIdentity(cwd) ||
    (workspaceRoot &&
      workspaceContainerIdentity !== manifestIdentity(join(cwd, dirname(workspaceRoot))))
  )
    return undefined;
  const scripts = manifest.scripts;
  const packageScripts =
    scripts && typeof scripts === "object" && !Array.isArray(scripts)
      ? (scripts as Record<string, unknown>)
      : undefined;
  const body = packageScripts?.[scriptName];
  if (typeof body !== "string" || !body.trim()) return undefined;
  const preHook = packageScripts?.[`pre${scriptName}`];
  const postHook = packageScripts?.[`post${scriptName}`];
  if (
    [preHook, postHook].some(
      (hookBody) => typeof hookBody === "string" && hookBody.trim().length > 0,
    )
  ) {
    return undefined;
  }
  const configDigest = createHash("sha256")
    .update(
      JSON.stringify({
        scriptName,
        body,
        preHook: typeof preHook === "string" ? preHook : null,
        postHook: typeof postHook === "string" ? postHook : null,
        rootIdentity,
        cwdIdentity,
        checkManifestIdentity,
        workspaceContainerIdentity,
        workspaceRoot,
        workspaceSelection,
        packageName,
      }),
    )
    .digest("hex");
  return { body, configDigest, ...(workspaceRoot ? { workspaceRoot } : {}) };
}

const NEUTRAL_VALUE_TAKING_CHECK_FLAGS = new Set([
  "--reporter",
  "--max-warnings",
  "--parser",
  "--rulesdir",
]);
const ESLINT_NEUTRAL_VALUE_FLAGS = new Set([...NEUTRAL_VALUE_TAKING_CHECK_FLAGS, "--ext"]);
const TSC_PROJECT_VALUE_FLAGS = new Set(["-p", "--project"]);
const TSC_OPTIONAL_BOOLEAN_VALUE_FLAGS = new Set(["--pretty"]);

function positionalArguments(
  arguments_: string[],
  neutralValueFlags: ReadonlySet<string> = NEUTRAL_VALUE_TAKING_CHECK_FLAGS,
  optionalBooleanValueFlags: ReadonlySet<string> = new Set(),
): string[] {
  const positional: string[] = [];
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (!argument) continue;
    if (argument === "--") continue;
    const flag = argument.split("=", 1)[0]?.toLowerCase();
    if (flag && optionalBooleanValueFlags.has(flag)) {
      const next = arguments_[index + 1]?.toLowerCase();
      if (!argument.includes("=") && (next === "true" || next === "false")) index += 1;
      continue;
    }
    if (flag && neutralValueFlags.has(flag)) {
      if (!argument.includes("=") && arguments_[index + 1]) index += 1;
      continue;
    }
    if (argument.startsWith("-")) continue;
    positional.push(argument);
  }
  return positional;
}

function scopedPaths(
  arguments_: string[],
  neutralValueFlags?: ReadonlySet<string>,
  optionalBooleanValueFlags?: ReadonlySet<string>,
): string[] | undefined {
  const paths = positionalArguments(
    arguments_,
    neutralValueFlags,
    optionalBooleanValueFlags,
  ).flatMap((argument) => {
    const value = argument.includes("=") ? (argument.split("=").at(-1) ?? argument) : argument;
    if (value.startsWith("-")) return [];
    if (!/[/.]/.test(value) && !/^(?:src|apps|packages)$/i.test(value)) return [];
    if (
      !/\.(?:[cm]?[jt]sx?|json|md)$/i.test(value) &&
      !/^(?:src|apps|packages)(?:\/|$)/i.test(value)
    ) {
      return [];
    }
    return [safePath(value)].filter((path): path is string => path !== undefined);
  });
  return paths.length > 0 ? [...new Set(paths)].slice(0, 20) : undefined;
}

function hasScopedArguments(
  arguments_: string[],
  neutralValueFlags?: ReadonlySet<string>,
  optionalBooleanValueFlags?: ReadonlySet<string>,
): boolean {
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (!argument) continue;
    if (argument === "--root" || argument.startsWith("--root=")) {
      const root = argument.includes("=")
        ? argument.slice(argument.indexOf("=") + 1)
        : arguments_[index + 1];
      if (root && root !== ".") return true;
    }
  }
  return positionalArguments(arguments_, neutralValueFlags, optionalBooleanValueFlags).some(
    (argument) => argument !== ".",
  );
}

/**
 * Python checks are intentionally narrower than JS/Rust recognition: only an
 * explicit `.` proves project-wide intent, scoped evidence requires concrete
 * positional paths, and every flag is initially outside the certified contract.
 */
function recognizePythonCheckInvocation(tokens: string[]): RecognizedCheckInvocation | undefined {
  const executable = tokens[0]?.toLowerCase();
  const arguments_ = tokens.slice(1);
  if (executable === "pytest") {
    if (arguments_.some((argument) => !argument || argument.startsWith("-"))) return undefined;
    const outputParser = "pytest-test-summary-v1" as const;
    if (arguments_.length === 0) {
      return { checkName: "tests", fullProject: false, outputParser };
    }
    if (arguments_.length > 20) return undefined;
    const paths: string[] = [];
    for (const argument of arguments_) {
      if (argument.includes("::")) return undefined;
      if (argument === ".") continue;
      const path = safePath(argument);
      if (!path) return undefined;
      paths.push(path);
    }
    if (arguments_.includes(".")) {
      return { checkName: "tests", fullProject: true, outputParser };
    }
    return {
      checkName: "tests",
      fullProject: false,
      paths: [...new Set(paths)],
      outputParser,
    };
  }
  if (executable !== "mypy") return undefined;
  const checkName = "typecheck";
  if (
    arguments_.length === 0 ||
    arguments_.some((argument) => !argument || argument.startsWith("-"))
  ) {
    return undefined;
  }
  if (arguments_.length === 1 && arguments_[0] === ".") {
    return { checkName, fullProject: true };
  }
  const paths: string[] = [];
  for (const argument of arguments_) {
    const path = safePath(argument);
    if (!path?.toLowerCase().endsWith(".py")) return undefined;
    paths.push(path);
  }
  return { checkName, fullProject: false, paths: [...new Set(paths)].slice(0, 20) };
}

function goPackageScope(argument: string): string | undefined {
  if (argument === ".") return undefined;
  if (!argument.startsWith("./")) return undefined;
  let value = argument.slice(2);
  if (!value.endsWith("/...")) return undefined;
  value = value.slice(0, -4);
  if (!value || value.includes("...")) return undefined;
  const path = safePath(value);
  if (!path || path.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
    return undefined;
  }
  return path;
}

/** Go test evidence is certified only for uncached JSON event streams. */
function recognizeGoCheckInvocation(tokens: string[]): RecognizedCheckInvocation | undefined {
  if (tokens[0]?.toLowerCase() !== "go" || tokens[1]?.toLowerCase() !== "test") return undefined;
  const outputParser = "go-test-json-v1" as const;
  const arguments_ = tokens.slice(2);
  let json = false;
  let uncached = false;
  const packages: string[] = [];
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (!argument) return undefined;
    if (argument === "-json") {
      if (json) return undefined;
      json = true;
      continue;
    }
    if (argument === "-count=1") {
      if (uncached) return undefined;
      uncached = true;
      continue;
    }
    if (argument === "-count" && arguments_[index + 1] === "1") {
      if (uncached) return undefined;
      uncached = true;
      index += 1;
      continue;
    }
    if (argument.startsWith("-")) return undefined;
    packages.push(argument);
  }
  if (!json || !uncached || packages.length > 20) return undefined;
  if (packages.includes("./...")) {
    if (
      packages.some(
        (argument) =>
          argument !== "./..." && argument !== "." && goPackageScope(argument) === undefined,
      )
    ) {
      return undefined;
    }
    return { checkName: "tests", fullProject: true, outputParser };
  }
  const paths: string[] = [];
  for (const argument of packages) {
    if (argument === ".") continue;
    const path = goPackageScope(argument);
    if (!path) return undefined;
    paths.push(path);
  }
  return {
    checkName: "tests",
    fullProject: false,
    ...(paths.length > 0 ? { paths: [...new Set(paths)] } : {}),
    outputParser,
  };
}

const CARGO_CHECK_KINDS: Record<string, RecognizedCheckName> = {
  test: "tests",
  check: "typecheck",
  clippy: "lint",
  build: "build",
};
const CARGO_NARROWING_VALUE_FLAGS = new Set([
  "--package",
  "-p",
  "--exclude",
  "--bin",
  "--example",
  "--test",
  "--bench",
]);
const CARGO_NEUTRAL_VALUE_FLAGS = new Set([
  "--target",
  "--target-dir",
  "--jobs",
  "-j",
  "--profile",
  "--color",
  "--message-format",
]);
const CARGO_NARROWING_BOOLEAN_FLAGS = new Set([
  "--lib",
  "--bins",
  "--examples",
  "--tests",
  "--benches",
  "--doc",
  "--no-default-features",
]);
const CARGO_NEUTRAL_BOOLEAN_FLAGS = new Set([
  "--all-targets",
  "--all-features",
  "--release",
  "-r",
  "--offline",
  "--locked",
  "--frozen",
  "--quiet",
  "-q",
  "--verbose",
  "-v",
  "--keep-going",
  "--ignore-rust-version",
  "--future-incompat-report",
  "--no-fail-fast",
  "--no-deps",
]);

type RecognizedCargoInvocation = {
  checkName: RecognizedCheckName;
  fullProject: boolean;
  mutatesSource?: boolean;
};

function splitCargoFlag(argument: string): [string, string | undefined] {
  const equals = argument.indexOf("=");
  return equals === -1
    ? [argument, undefined]
    : [argument.slice(0, equals), argument.slice(equals + 1)];
}

/**
 * Conservatively classify cargo check commands. Only an explicit workspace-wide
 * invocation is treated as full-project: bare cargo commands depend on
 * default-members/package discovery that this parser does not inspect.
 */
function recognizeCargoCheckInvocation(tokens: string[]): RecognizedCargoInvocation | undefined {
  const subcommand = tokens[1]?.toLowerCase();
  const checkName = subcommand ? CARGO_CHECK_KINDS[subcommand] : undefined;
  if (!checkName) return undefined;

  let workspace = false;
  let packageScoped = false;
  let narrowed = false;
  let mutatesSource = false;
  const arguments_ = tokens.slice(2);
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (!argument || argument === "--") return undefined;
    const [flag, inlineValue] = splitCargoFlag(argument);
    if (flag === "--workspace" || flag === "--all") {
      if (inlineValue !== undefined) return undefined;
      workspace = true;
      continue;
    }
    if (CARGO_NARROWING_VALUE_FLAGS.has(flag)) {
      const value = inlineValue ?? arguments_[index + 1];
      if (!value || value.startsWith("-")) return undefined;
      if (inlineValue === undefined) index += 1;
      narrowed = true;
      if (flag === "--package" || flag === "-p") packageScoped = true;
      continue;
    }
    if (flag === "--features") {
      const value = inlineValue ?? arguments_[index + 1];
      if (!value || value.startsWith("-")) return undefined;
      if (inlineValue === undefined) index += 1;
      narrowed = true;
      continue;
    }
    if (CARGO_NEUTRAL_VALUE_FLAGS.has(flag)) {
      const value = inlineValue ?? arguments_[index + 1];
      if (!value || value.startsWith("-")) return undefined;
      if (inlineValue === undefined) index += 1;
      continue;
    }
    if (CARGO_NARROWING_BOOLEAN_FLAGS.has(flag)) {
      if (inlineValue !== undefined) return undefined;
      narrowed = true;
      continue;
    }
    if (CARGO_NEUTRAL_BOOLEAN_FLAGS.has(flag)) {
      if (inlineValue !== undefined) return undefined;
      continue;
    }
    if (subcommand === "clippy" && flag === "--fix") {
      if (inlineValue !== undefined) return undefined;
      mutatesSource = true;
      continue;
    }
    if (flag === "--manifest-path" || flag === "--config" || flag === "-Z") return undefined;
    if (subcommand === "test" && flag === "--no-run") return undefined;
    if (argument.startsWith("-")) return undefined;
    narrowed = true;
  }
  if (workspace && packageScoped) return undefined;
  return {
    checkName,
    fullProject: workspace && !narrowed,
    ...(mutatesSource ? { mutatesSource: true } : {}),
  };
}

type GitReadOnlyFlagRule =
  | { kind: "boolean" }
  | { kind: "optional-inline-value"; validValue: RegExp }
  | { kind: "value"; validValue: RegExp };

function parseGitReadOnlyArguments(
  arguments_: string[],
  rules: Record<string, GitReadOnlyFlagRule>,
  options: { allowNumericShort?: boolean } = {},
): boolean {
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (!argument) return false;
    if (argument === "--") continue;
    if (!argument.startsWith("-")) continue;
    if (options.allowNumericShort && /^-\d{1,4}$/.test(argument)) continue;
    const equals = argument.indexOf("=");
    const flag = equals === -1 ? argument : argument.slice(0, equals);
    const inlineValue = equals === -1 ? undefined : argument.slice(equals + 1);
    const rule = rules[flag];
    if (!rule) return false;
    if (rule.kind === "boolean") {
      if (inlineValue !== undefined) return false;
      continue;
    }
    if (rule.kind === "optional-inline-value") {
      if (inlineValue !== undefined && !rule.validValue.test(inlineValue)) return false;
      continue;
    }
    const value = inlineValue ?? arguments_[index + 1];
    if (!value || value.startsWith("-") || !rule.validValue.test(value)) return false;
    if (inlineValue === undefined) index += 1;
  }
  return true;
}

const GIT_DIFF_READ_ONLY_FLAGS: Record<string, GitReadOnlyFlagRule> = {
  "--stat": { kind: "boolean" },
  "--name-only": { kind: "boolean" },
  "--name-status": { kind: "boolean" },
  "--numstat": { kind: "boolean" },
  "--shortstat": { kind: "boolean" },
  "--summary": { kind: "boolean" },
  "--compact-summary": { kind: "boolean" },
  "--raw": { kind: "boolean" },
  "--patch": { kind: "boolean" },
  "-p": { kind: "boolean" },
  "--no-patch": { kind: "boolean" },
  "--cached": { kind: "boolean" },
  "--staged": { kind: "boolean" },
  "--merge-base": { kind: "boolean" },
  "--no-color": { kind: "boolean" },
  "--binary": { kind: "boolean" },
  "--text": { kind: "boolean" },
  "--ignore-space-change": { kind: "boolean" },
  "--ignore-all-space": { kind: "boolean" },
  "--ignore-blank-lines": { kind: "boolean" },
  "--find-renames": { kind: "boolean" },
  "--no-renames": { kind: "boolean" },
  "--check": { kind: "boolean" },
  "--exit-code": { kind: "boolean" },
  "--quiet": { kind: "boolean" },
  "--relative": { kind: "boolean" },
  "--no-prefix": { kind: "boolean" },
  "--color": { kind: "value", validValue: /^(?:always|auto|never)$/ },
  "--unified": { kind: "value", validValue: /^\d{1,4}$/ },
  "-U": { kind: "value", validValue: /^\d{1,4}$/ },
};

const GIT_STATUS_READ_ONLY_FLAGS: Record<string, GitReadOnlyFlagRule> = {
  "--short": { kind: "boolean" },
  "-s": { kind: "boolean" },
  "--branch": { kind: "boolean" },
  "-b": { kind: "boolean" },
  "--long": { kind: "boolean" },
  "--porcelain": { kind: "optional-inline-value", validValue: /^(?:v1|v2)$/ },
  "--show-stash": { kind: "boolean" },
  "--ahead-behind": { kind: "boolean" },
  "--no-ahead-behind": { kind: "boolean" },
  "--renames": { kind: "boolean" },
  "--no-renames": { kind: "boolean" },
  "--ignored": { kind: "boolean" },
  "-z": { kind: "boolean" },
  "--verbose": { kind: "boolean" },
  "-v": { kind: "boolean" },
  "--column": { kind: "boolean" },
  "--no-column": { kind: "boolean" },
  "--untracked-files": { kind: "value", validValue: /^(?:no|normal|all)$/ },
  "-u": { kind: "value", validValue: /^(?:no|normal|all)$/ },
};

const GIT_LOG_READ_ONLY_FLAGS: Record<string, GitReadOnlyFlagRule> = {
  "--oneline": { kind: "boolean" },
  "--decorate": { kind: "boolean" },
  "--no-decorate": { kind: "boolean" },
  "--graph": { kind: "boolean" },
  "--all": { kind: "boolean" },
  "--stat": { kind: "boolean" },
  "--name-only": { kind: "boolean" },
  "--name-status": { kind: "boolean" },
  "--numstat": { kind: "boolean" },
  "--shortstat": { kind: "boolean" },
  "--summary": { kind: "boolean" },
  "--patch": { kind: "boolean" },
  "-p": { kind: "boolean" },
  "--no-patch": { kind: "boolean" },
  "--follow": { kind: "boolean" },
  "--first-parent": { kind: "boolean" },
  "--reverse": { kind: "boolean" },
  "--no-color": { kind: "boolean" },
  "--date": { kind: "value", validValue: /^[a-z0-9:+-]+$/i },
  "--format": { kind: "value", validValue: /^\S+$/ },
  "--pretty": { kind: "value", validValue: /^\S+$/ },
  "--max-count": { kind: "value", validValue: /^\d{1,4}$/ },
  "-n": { kind: "value", validValue: /^\d{1,4}$/ },
  "--since": { kind: "value", validValue: /^\S+$/ },
  "--until": { kind: "value", validValue: /^\S+$/ },
  "--author": { kind: "value", validValue: /^\S+$/ },
  "--grep": { kind: "value", validValue: /^\S+$/ },
};

const GIT_SHOW_READ_ONLY_FLAGS: Record<string, GitReadOnlyFlagRule> = {
  ...GIT_DIFF_READ_ONLY_FLAGS,
  "--oneline": { kind: "boolean" },
  "--decorate": { kind: "boolean" },
  "--no-decorate": { kind: "boolean" },
  "--date": { kind: "value", validValue: /^[a-z0-9:+-]+$/i },
  "--format": { kind: "value", validValue: /^\S+$/ },
  "--pretty": { kind: "value", validValue: /^\S+$/ },
};

function simpleShellTokens(command: string | undefined): string[] | undefined {
  const text = command?.trim();
  if (
    !text ||
    SHELL_EXPANSION_CHARACTERS.some((character) => text.includes(character)) ||
    /['";&|<>\n\r]/.test(text)
  ) {
    return undefined;
  }
  return text.split(/\s+/);
}

/**
 * Conservatively recognizes a small set of read-only inspection commands for
 * QA invalidation only. This is not an execution permission decision.
 */
/**
 * Quote-aware tokenizer for read-only inspection only: quotes group arguments,
 * unquoted shell operators/redirections/expansions reject the command. Quoted
 * operator characters lose their meaning in every shell, so they are safe to
 * keep inside an argument.
 */
function readOnlyShellTokens(command: string | undefined): string[] | undefined {
  const text = command?.trim();
  if (!text) return undefined;
  const tokens: string[] = [];
  let current = "";
  let quote: string | undefined;
  let hasToken = false;
  for (const character of text) {
    if (quote) {
      if (character === quote) {
        quote = undefined;
      } else {
        // Command substitution still expands inside double quotes.
        if (quote === '"' && (character === "$" || character === "`")) return undefined;
        current += character;
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      hasToken = true;
      continue;
    }
    if (/\s/.test(character)) {
      if (hasToken || current) tokens.push(current);
      current = "";
      hasToken = false;
      continue;
    }
    if (/["';&|<>\n\r]/.test(character)) return undefined;
    if (SHELL_EXPANSION_CHARACTERS.some((expansion) => character === expansion)) return undefined;
    current += character;
  }
  if (quote) return undefined;
  if (hasToken || current) tokens.push(current);
  return tokens.length > 0 ? tokens : undefined;
}

export function recognizeReadOnlyInspectionCommand(
  toolName: string,
  command: string | undefined,
): boolean {
  if (toolName !== "bash" && toolName !== "terminal_run") return false;
  const tokens = readOnlyShellTokens(command);
  if (!tokens) return false;
  // Intrinsically read-only binaries: mutation is impossible without shell
  // redirection or operators, which simpleShellTokens already rejects.
  const READ_ONLY_BINARIES = new Set([
    "cat",
    "echo",
    "file",
    "grep",
    "head",
    "ls",
    "pwd",
    "tail",
    "wc",
    "which",
  ]);
  if (READ_ONLY_BINARIES.has(tokens[0] ?? "")) return true;
  if (tokens[0] === "find") {
    return !tokens.some((token) =>
      ["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fls", "-fprint", "-fprintf"].includes(
        token,
      ),
    );
  }
  if (tokens[0] !== "git") return false;
  const subcommand = tokens[1];
  const arguments_ = tokens.slice(2);
  if (subcommand === "status")
    return parseGitReadOnlyArguments(arguments_, GIT_STATUS_READ_ONLY_FLAGS);
  if (subcommand === "diff") return parseGitReadOnlyArguments(arguments_, GIT_DIFF_READ_ONLY_FLAGS);
  if (subcommand === "log") {
    return parseGitReadOnlyArguments(arguments_, GIT_LOG_READ_ONLY_FLAGS, {
      allowNumericShort: true,
    });
  }
  if (subcommand === "show") return parseGitReadOnlyArguments(arguments_, GIT_SHOW_READ_ONLY_FLAGS);
  return false;
}

function isPackageExecutionWrapperLike(tokens: string[]): boolean {
  const executable = tokens[0]?.toLowerCase();
  const subcommand = tokens[1]?.toLowerCase();
  return (
    executable === "bunx" ||
    (executable === "bun" && subcommand === "x") ||
    ((executable === "npm" || executable === "pnpm" || executable === "yarn") &&
      (subcommand === "exec" || subcommand === "x" || subcommand === "dlx"))
  );
}

/**
 * Unwrap only package-manager forms whose local resolution contract is explicit
 * enough to prove which check executable ran. Download-capable executors and
 * ambiguous executor flags fail closed.
 */
function packageExecutionWrapperTokens(tokens: string[]): string[] | undefined {
  if (tokens.some((token) => token.includes("\\") || token.includes("%"))) return undefined;
  const executable = tokens[0]?.toLowerCase();
  const subcommand = tokens[1]?.toLowerCase();
  const directLocalExec = (start: number): string[] | undefined => {
    const nested = tokens.slice(start);
    const program = nested[0]?.toLowerCase();
    if (
      !program ||
      program.startsWith("-") ||
      !["vitest", "jest", "mocha", "tsc", "eslint", "biome", "vite"].includes(program)
    ) {
      return undefined;
    }
    return nested;
  };

  if (executable === "pnpm" && subcommand === "exec") {
    return directLocalExec(2);
  }
  // PATH fallback is inherited from direct check executables and unchanged by this wrapper contract.
  if (executable === "yarn" && subcommand === "exec" && tokens[2] === "--") {
    return directLocalExec(3);
  }
  return undefined;
}

/** Recognize only direct, supported check invocations by bash/terminal_run. */
export function recognizeCheckInvocation(
  toolName: string,
  command: string | undefined,
  cwd?: string,
): RecognizedCheckInvocation | undefined {
  if ((toolName !== "bash" && toolName !== "terminal_run") || !command) return undefined;
  const text = command.trim();
  if (
    !text ||
    SHELL_EXPANSION_CHARACTERS.some((character) => text.includes(character)) ||
    /['";&|<>\n\r]/.test(text)
  ) {
    return undefined;
  }
  const tokens = text.split(/\s+/);
  if (
    tokens.some(
      (token) =>
        /^(?:--help|--version|--listtests|--list-tests|--list|--showconfig)(?:=.*)?$/i.test(
          token,
        ) || /^-[hv]$/i.test(token),
    )
  ) {
    return undefined;
  }
  const mutatesSource = tokens.some((token) =>
    /^(?:-u|--(?:write|fix|apply|update|updatesnapshot|update-snapshot))(?:=.*)?$/i.test(token),
  );
  const executable = tokens[0]?.toLowerCase();
  if (!executable) return undefined;
  const wrapperLike = isPackageExecutionWrapperLike(tokens);
  let effectiveTokens = tokens;
  let effectiveExecutable = executable;
  if (wrapperLike) {
    const nested = packageExecutionWrapperTokens(tokens);
    if (!nested?.[0]) return undefined;
    effectiveTokens = nested;
    effectiveExecutable = nested[0].toLowerCase();
  }

  let kind: RecognizedCheckName | undefined;
  let argumentStart = 1;
  if (!wrapperLike && (executable === "npm" || executable === "pnpm" || executable === "yarn")) {
    let cursor = 1;
    let workspace: string | undefined;
    if (executable === "npm") {
      while (cursor < tokens.length) {
        const option = tokens[cursor]?.toLowerCase();
        if (option === "--workspace" || option === "-w") {
          const next = tokens[cursor + 1];
          if (!next || workspace) return undefined;
          workspace = next;
          cursor += 2;
        } else if (option?.startsWith("--workspace=") || option?.startsWith("-w=")) {
          if (workspace) return undefined;
          const workspaceOption = tokens[cursor] ?? "";
          workspace = workspaceOption.slice(workspaceOption.indexOf("=") + 1);
          if (!workspace) return undefined;
          cursor += 1;
        } else {
          break;
        }
      }
    }
    const scriptIndex = tokens[cursor]?.toLowerCase() === "run" ? cursor + 1 : cursor;
    const script = tokens[scriptIndex]?.toLowerCase();
    kind = script ? CHECK_SCRIPTS[script] : undefined;
    argumentStart = scriptIndex + 1;
    if (kind && mutatesSource) {
      return { checkName: kind, fullProject: true, mutatesSource: true };
    }
    // Only terminal_run applies the npm CLI policy. Pi bash and other package
    // managers have independent config/env semantics and cannot certify scripts.
    const controlled =
      toolName === "terminal_run" && controlledNpmScriptShell()
        ? parseControlledNpmCheck(text)
        : undefined;
    if (!controlled) return undefined;
    if (kind && cwd && tokens.length === argumentStart) {
      const resolved = resolvePackageCheckScript(cwd, workspace, script ?? "");
      if (!resolved) return undefined;
      const workspaceRoot = resolved.workspaceRoot;
      if (workspace && !workspaceRoot) return undefined;
      const body = recognizeCheckInvocation(toolName, resolved.body);
      if (!body || body.checkName !== kind || body.mutatesSource) return undefined;
      return {
        ...body,
        packageConfigDigest: resolved.configDigest,
        fullProject: workspace ? false : body.fullProject,
        ...(workspace
          ? {
              workspace,
              paths:
                body.paths?.map((path) => `${workspaceRoot}/${path}`) ??
                (workspaceRoot ? [workspaceRoot] : []),
            }
          : {}),
      };
    }
    return undefined;
  } else if (effectiveExecutable === "npx") {
    const program = effectiveTokens[1]?.toLowerCase();
    if (program === "vitest" && effectiveTokens[2]?.toLowerCase() === "run") {
      kind = "tests";
      argumentStart = 3;
    } else if (program === "jest" || program === "mocha") {
      kind = "tests";
      argumentStart = 2;
    } else if (program === "tsc") {
      kind = "typecheck";
      argumentStart = 2;
    } else if (program === "eslint") {
      kind = "lint";
      argumentStart = 2;
    } else if (program === "biome" && effectiveTokens[2]?.toLowerCase() === "check") {
      kind = "lint";
      argumentStart = 3;
    } else if (program === "vite" && effectiveTokens[2]?.toLowerCase() === "build") {
      kind = "build";
      argumentStart = 3;
    }
    // npx routes through npm exec and its configurable script-shell. Neither
    // executor applies a pinned policy for it; only mutation invalidation is safe.
    if (!mutatesSource) return undefined;
  } else if (effectiveExecutable === "vitest" && effectiveTokens[1]?.toLowerCase() === "run") {
    kind = "tests";
    argumentStart = 2;
  } else if (effectiveExecutable === "jest" || effectiveExecutable === "mocha") {
    kind = "tests";
    argumentStart = 1;
  } else if (effectiveExecutable === "tsc") {
    kind = "typecheck";
  } else if (effectiveExecutable === "eslint") {
    kind = "lint";
  } else if (effectiveExecutable === "biome" && effectiveTokens[1]?.toLowerCase() === "check") {
    kind = "lint";
    argumentStart = 2;
  } else if (effectiveExecutable === "vite" && effectiveTokens[1]?.toLowerCase() === "build") {
    kind = "build";
    argumentStart = 2;
  } else if (!wrapperLike && (effectiveExecutable === "mypy" || effectiveExecutable === "pytest")) {
    return recognizePythonCheckInvocation(effectiveTokens);
  } else if (!wrapperLike && effectiveExecutable === "go") {
    return recognizeGoCheckInvocation(effectiveTokens);
  } else if (!wrapperLike && effectiveExecutable === "cargo") {
    const cargoInvocation = recognizeCargoCheckInvocation(effectiveTokens);
    return cargoInvocation
      ? {
          ...cargoInvocation,
          ...(cargoInvocation.checkName === "tests"
            ? { outputParser: "cargo-test-summary-v1" as const }
            : {}),
        }
      : undefined;
  }

  if (!kind) return undefined;
  const arguments_ = effectiveTokens.slice(argumentStart);
  const neutralValueFlags =
    effectiveExecutable === "tsc"
      ? TSC_PROJECT_VALUE_FLAGS
      : effectiveExecutable === "eslint"
        ? ESLINT_NEUTRAL_VALUE_FLAGS
        : undefined;
  const optionalBooleanValueFlags =
    effectiveExecutable === "tsc" ? TSC_OPTIONAL_BOOLEAN_VALUE_FLAGS : undefined;
  const paths = scopedPaths(arguments_, neutralValueFlags, optionalBooleanValueFlags);
  return {
    checkName: kind,
    fullProject: !hasScopedArguments(arguments_, neutralValueFlags, optionalBooleanValueFlags),
    ...(paths ? { paths } : {}),
    ...(mutatesSource ? { mutatesSource: true } : {}),
    ...(kind === "tests" && arguments_.some(permitsNoTests) ? { allowsNoTests: true } : {}),
    ...(kind === "tests" ? { outputParser: "js-test-summary-v1" as const } : {}),
  };
}

function evidenceRef(
  input: SummarizeRunQAInput,
  check: string,
  status: VerificationEvidenceStatus,
  eventId?: string,
  paths?: string[],
  revision?: string,
): HarnessEvidenceRef {
  const result: HarnessEvidenceRef = {
    kind: "check",
    status,
    runId: input.runId,
    label: CHECK_LABELS[check]?.label ?? "Required check",
    ...(["tests", "typecheck", "lint", "build"].includes(check)
      ? { checkName: check as HarnessTaskCheckKind }
      : {}),
  };
  if (eventId) {
    result.id = eventId.slice(0, 120);
    result.eventId = eventId.slice(0, 120);
  }
  if (revision) result.revision = revision.slice(0, 120);
  if (paths) result.paths = paths;
  return result;
}

export function summarizeRunQA(input: SummarizeRunQAInput): HarnessQAResult {
  const requested = [
    ...new Set(
      input.requiredChecks.map(
        (identity, index) => checkKey(identity) ?? `unknown-required-${index}`,
      ),
    ),
  ];
  const required = input.requiredChecks.length > 0;

  const events = input.events
    .slice(-MAX_EVENTS)
    .filter((event) => event.sessionId === input.sessionId && event.runId === input.runId);
  const starts = new Map<
    string,
    {
      event: Extract<RunQAEvent, { type: "tool.started" }>;
      checkName?: RecognizedCheckName;
      paths?: string[];
      fullProject?: boolean;
      mutatesSource?: boolean;
      allowsNoTests?: boolean;
      generation: number;
      sequence: number;
    }
  >();
  const invalidatingActions = new Set<string>();
  const observedChecks = new Set<RecognizedCheckName>();
  const latest = new Map<string, HarnessEvidenceRef>();
  const latestSequence = new Map<string, number>();
  let generation = 0;

  for (const [sequence, event] of events.entries()) {
    if (event.type === "tool.started") {
      const shellTool = event.toolName === "bash" || event.toolName === "terminal_run";
      const invocation = shellTool
        ? recognizeCheckInvocation(event.toolName, event.command)
        : undefined;
      const checkName = checkKey(event.checkName) ?? invocation?.checkName;
      const paths = event.paths ?? invocation?.paths;
      const fullProject = event.fullProject ?? invocation?.fullProject;
      const mutatesSource = event.mutatesSource ?? invocation?.mutatesSource;
      const allowsNoTests = event.allowsNoTests ?? invocation?.allowsNoTests;
      const sourceMutation =
        mutatesSource === true ||
        ["write", "edit", "terminal_write"].includes(event.toolName) ||
        (event.toolName.startsWith("mcp_") && !event.toolName.startsWith("mcp_v1_allowlisted_"));
      const unclassifiedShellAction =
        shellTool &&
        !invocation &&
        !checkName &&
        !recognizeReadOnlyInspectionCommand(event.toolName, event.command);
      if (checkName && !sourceMutation) observedChecks.add(checkName);
      if (sourceMutation || unclassifiedShellAction) {
        generation += 1;
        latest.clear();
        latestSequence.clear();
        invalidatingActions.add(event.toolCallId);
      }
      starts.set(event.toolCallId, {
        event,
        ...(checkName ? { checkName } : {}),
        ...(paths ? { paths } : {}),
        ...(fullProject ? { fullProject: true } : {}),
        ...(mutatesSource ? { mutatesSource: true } : {}),
        ...(allowsNoTests ? { allowsNoTests: true } : {}),
        generation,
        sequence,
      });
      continue;
    }

    if (event.type === "tool.ended" && invalidatingActions.delete(event.toolCallId)) {
      generation += 1;
      latest.clear();
      latestSequence.clear();
    }

    if (event.type === "tool.ended" && event.checkConfigStable === false) {
      generation += 1;
      latest.clear();
      latestSequence.clear();
      continue;
    }

    if (event.type === "check.confirmed") {
      const check = checkKey(event.checkName);
      if (!check || !coversChangedPaths(event.paths, input.changedPaths, false)) continue;
      observedChecks.add(check);
      latest.set(
        check,
        evidenceRef(
          input,
          check,
          "user_confirmed",
          event.eventId,
          evidencePaths(event.paths),
          event.revision,
        ),
      );
      latestSequence.set(check, sequence);
      continue;
    }

    const started = starts.get(event.toolCallId);
    if (!started || (event.toolName && started.event.toolName !== event.toolName)) continue;
    const shellTool = event.toolName === "bash" || event.toolName === "terminal_run";
    const endCheck = shellTool
      ? (checkKey(event.checkName) ??
        recognizeCheckInvocation(event.toolName, event.command)?.checkName)
      : checkKey(event.checkName);
    if (endCheck && started.checkName && endCheck !== started.checkName) continue;
    const check = started.checkName;
    if (
      !check ||
      started.mutatesSource === true ||
      started.generation !== generation ||
      !coversChangedPaths(
        event.paths ?? started.paths,
        input.changedPaths,
        event.fullProject ?? started.fullProject,
      )
    )
      continue;
    const eligibleShell =
      started.event.toolName === "bash" || started.event.toolName === "terminal_run";
    let status: VerificationEvidenceStatus;
    if (event.timedOut) status = "timed_out";
    else if (event.aborted) status = "cancelled";
    else if (event.skipped) status = "skipped";
    else if (event.error || (event.exitCode !== undefined && event.exitCode !== 0)) {
      status = "failed";
    } else if (!eligibleShell || event.exitCode === undefined) {
      status = "unavailable";
    } else if (
      check === "tests" &&
      (!event.outputMetadata ||
        event.outputMetadata.capture !== "complete" ||
        event.outputMetadata.facts?.zeroTestsIndicator === true ||
        event.outputMetadata.facts?.skippedOnlyIndicator === true ||
        (started.allowsNoTests === true && event.outputMetadata.facts?.positiveExecution !== true))
    ) {
      status = "unavailable";
    } else status = "passed";
    latest.set(
      check,
      evidenceRef(
        input,
        check,
        status,
        event.eventId,
        evidencePaths(event.paths ?? started.paths),
        event.revision ?? started.event.revision,
      ),
    );
    latestSequence.set(check, sequence);
  }

  for (const started of starts.values()) {
    const check = started.checkName;
    if (
      !check ||
      started.mutatesSource === true ||
      started.generation !== generation ||
      started.sequence <= (latestSequence.get(check) ?? -1)
    ) {
      continue;
    }
    latest.set(
      check,
      evidenceRef(
        input,
        check,
        "unavailable",
        undefined,
        evidencePaths(started.paths),
        started.event.revision,
      ),
    );
    latestSequence.set(check, started.sequence);
  }

  const requiredEvidence = requested.map(
    (check) => latest.get(check) ?? evidenceRef(input, check, "missing"),
  );
  const observedEvidence = [...observedChecks]
    .filter((check) => !requested.includes(check))
    .map((check) => latest.get(check) ?? evidenceRef(input, check, "missing"));
  const evidence = [...requiredEvidence, ...observedEvidence].slice(0, MAX_EVIDENCE);
  if (!required && evidence.length === 0) {
    return { required: false, status: "not_required", reasonCode: "qa_not_required", evidence: [] };
  }
  // Optional evidence cannot fulfill or dilute a required check obligation.
  const statuses = (required ? requiredEvidence : observedEvidence).map(({ status }) => status);
  let status: AutoQAStatus;
  let reasonCode: string;
  if (statuses.includes("failed")) {
    status = "failed";
    reasonCode = "required_check_failed";
  } else if (statuses.includes("timed_out")) {
    status = "timed_out";
    reasonCode = "required_check_timed_out";
  } else if (statuses.includes("cancelled")) {
    status = "cancelled";
    reasonCode = "required_check_cancelled";
  } else if (statuses.includes("skipped")) {
    status = "skipped";
    reasonCode = "required_check_skipped";
  } else if (statuses.includes("missing")) {
    status = "missing";
    reasonCode = "required_check_missing";
  } else if (statuses.includes("unavailable")) {
    status = "unavailable";
    reasonCode = "required_check_unavailable";
  } else if (statuses.includes("user_confirmed")) {
    status = "user_confirmed";
    reasonCode = "automated_check_unverified";
  } else {
    status = "passed";
    reasonCode = "required_checks_passed";
  }

  if (!required) reasonCode = `observed_check_${status}`;
  return { required, status, reasonCode, evidence };
}

/** Keep passing evidence valid only for the source content observed at check start, end, and QA time. */
export function bindRunQAtoWorkspaceRevision(input: {
  result: HarnessQAResult;
  events: RunQAEvent[];
  workspaceRevision: string | undefined;
}): HarnessQAResult {
  const starts = new Map<string, Extract<RunQAEvent, { type: "tool.started" }>>();
  for (const event of input.events) {
    if (event.type === "tool.started") starts.set(event.toolCallId, event);
  }

  let invalidatedPass = false;
  const evidence = input.result.evidence.map((item) => {
    if (item.status !== "passed") return item;
    if (!item.eventId) {
      invalidatedPass = true;
      return { ...item, status: "unavailable" as const };
    }
    const ended = input.events.find(
      (event): event is Extract<RunQAEvent, { type: "tool.ended" }> =>
        event.type === "tool.ended" && event.eventId === item.eventId,
    );
    const started = ended ? starts.get(ended.toolCallId) : undefined;
    const current = input.workspaceRevision;
    const isCurrent = Boolean(
      current &&
        started?.workspaceRevision &&
        ended?.workspaceRevision &&
        ended.sourceStable === true &&
        started.workspaceRevision === ended.workspaceRevision &&
        ended.workspaceRevision === current,
    );
    if (!current || !isCurrent) {
      invalidatedPass = true;
      return { ...item, status: "unavailable" as const };
    }
    return { ...item, revision: current };
  });

  return {
    ...input.result,
    ...(input.result.status === "passed" && invalidatedPass
      ? {
          status: "unavailable" as const,
          reasonCode: input.result.required
            ? "required_check_unavailable"
            : "observed_check_unavailable",
        }
      : {}),
    evidence,
  };
}
