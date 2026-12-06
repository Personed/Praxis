import type { ToolCallEvent, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { PermissionAction } from "../../../shared/contracts";
import {
  BUILTIN_TOOL_CATALOG,
  GROUP_MEMBER_TOOL_NAMES,
  type ToolCapability,
  type ToolCatalogEntry,
  type ToolProfileName,
} from "../../../shared/tools";

/**
 * Runtime tool registry. Wraps the shared catalog with PI-SDK-dependent behavior:
 * dynamic permission classification and custom-tool registration. Built-in tools
 * come from the shared catalog; custom tools are registered at runtime and flow
 * through the same activation/permission/UI pipeline.
 */

export type ToolClassification = {
  action: PermissionAction;
  dangerous: boolean;
};

export type ToolClassifier = (event: ToolCallEvent) => ToolClassification;

/** Per-session adjustments layered on top of a profile's default active set. */
export type ToolOverrides = {
  enable?: string[];
  disable?: string[];
};

const WRITE_CAPABILITIES = new Set<ToolCapability>(["write", "shell", "process"]);

export type RegisterToolInput = {
  /** Catalog metadata; `kind` is forced to "custom". */
  entry: Omit<ToolCatalogEntry, "kind">;
  /** The PI tool definition handed to `createAgentSession({ customTools })`. */
  definition: ToolDefinition;
  /** Optional dynamic permission classifier (for tools whose risk depends on args). */
  classify?: ToolClassifier;
};

const DEFAULT_ACTION: PermissionAction = "mcp.call";

/** Primary target string for a tool call (command, path, else the raw input). */
export function getToolTarget(event: ToolCallEvent): string {
  if ((GROUP_MEMBER_TOOL_NAMES as readonly string[]).includes(event.toolName)) {
    const input = event.input as Record<string, unknown>;
    const taskId = input.taskId ?? input.id;
    if (typeof taskId === "string") return taskId;
  }
  if ("command" in event.input && typeof event.input.command === "string") {
    return event.input.command;
  }
  if ("path" in event.input && typeof event.input.path === "string") {
    return event.input.path;
  }
  return JSON.stringify(event.input);
}

/**
 * Write-mutating git subcommands behind optional global flags (`-C`, `-c`,
 * `--git-dir`, `--work-tree` in both spaced and `=` forms). `rebase`/`apply`/
 * `merge`/`cherry-pick`/`revert` are writes exactly like `commit`/`push`.
 */
function isGitWriteCommand(command: string): boolean {
  const flags = "(?:-C|-c|--git-dir|--work-tree)(?:\\s+|=)\\S+\\s+";
  // Legacy subcommands keep the exact original trailing-`\\b` semantics
  // (including its dead `checkout\\s+--` edge, which the Rust-parity fixture
  // encodes as shell.execute); newly added write subcommands use a lookahead
  // so dashed read-only subcommands like `merge-base` never match.
  return (
    new RegExp(
      `\\bgit\\s+(?:${flags})*(commit|push|reset|clean|checkout\\s+--|restore\\b|branch\\s+-D|worktree\\s+remove|stash\\s+(?:drop|clear))\\b`,
      "i",
    ).test(command) ||
    new RegExp(
      `\\bgit\\s+(?:${flags})*(rebase|apply|merge|cherry-pick|revert)(?![\\w-])`,
      "i",
    ).test(command)
  );
}

/**
 * Raw-string destructive-delete scan, mapped to the high-risk `file.delete`
 * action so the `auto` approval mode prompts exactly as its UI contract
 * promises ("deletes and git pushes"). Scanning the raw string — like the git
 * scan above — covers deletes hidden inside compounds (`ls && rm x`), wrappers
 * (`bash -c "rm -rf x"`, `env X=1 rm`, `nice rm`), quoted invocations and
 * absolute paths, because a miss stays silent in `auto` while a false positive
 * only prompts. Accepted over-prompts, documented: `echo "rm -rf"` and
 * `grep "rm x"` classify as file.delete even though nothing is deleted;
 * `grep -r "remover" .` never matches because `\b` boundaries are required.
 */
function isFileDeleteCommand(command: string): boolean {
  return (
    // Case-insensitive: APFS is case-insensitive by default on macOS, so
    // `RM -rf x` executes rm there.
    /\b(?:rm|rmdir|unlink|shred)\b/i.test(command) ||
    /(?:^|\s)-delete\b/i.test(command) ||
    /\bdd\s[^;|&]*\bof=\S/i.test(command)
  );
}

/**
 * Redirecting output straight into a raw storage device is destruction, not
 * an edit. Positive allowlist of destructive device families; pseudo-devices
 * that discard or forward bytes (null, zero, stdout, stderr, tty, fd/N, full,
 * random, pts/N...) stay out regardless of not being enumerated.
 */
function isDeviceWriteCommand(command: string): boolean {
  return /(?:^|\s)>+\s*\/dev\/(?:sd|hd|vd|xvd|nvme|mmcblk|mapper\/|disk|rdisk|loop)/i.test(command);
}

function isMutatingShellCommand(command: string): boolean {
  return /\b(rm|mv|touch|chmod|chown)\b|(^|\s)(>|>>|<<)\s*|\b(npm|pnpm|yarn)\s+(i|install|add)\b/i.test(
    command,
  );
}

function isUnresolvedPackageManagerCheckCommand(command: string): boolean {
  const tokens = command.trim().split(/\s+/);
  const packageManager = tokens[0]?.toLowerCase();
  if (packageManager !== "npm" && packageManager !== "pnpm" && packageManager !== "yarn") {
    return false;
  }
  let cursor = 1;
  if (packageManager === "yarn" && tokens[cursor]?.toLowerCase() === "workspace") {
    if (!tokens[cursor + 1]) return false;
    cursor += 2;
  } else if (packageManager !== "yarn") {
    while (cursor < tokens.length) {
      const option = tokens[cursor]?.toLowerCase();
      const workspaceOption =
        option === "--workspace" ||
        option === "-w" ||
        (packageManager === "pnpm" && (option === "--filter" || option === "-f"));
      if (workspaceOption) {
        if (!tokens[cursor + 1]) return false;
        cursor += 2;
        continue;
      }
      if (
        option?.startsWith("--workspace=") ||
        option?.startsWith("-w=") ||
        (packageManager === "pnpm" && option?.startsWith("--filter=")) ||
        (packageManager === "pnpm" && option?.startsWith("-f="))
      ) {
        cursor += 1;
        continue;
      }
      break;
    }
  }
  if (tokens[cursor]?.toLowerCase() === "run") cursor += 1;
  const scriptName = tokens[cursor]?.replace(/[;&|]+$/, "").toLowerCase();
  return ["test", "typecheck", "lint", "build"].includes(scriptName ?? "");
}

function isExpandedCheckCommand(command: string): boolean {
  if (!/[$`*?[\]{}()~;&|<>]/.test(command)) return false;
  return /^(?:npx\s+)?(?:vitest|jest|mocha|tsc|eslint|biome|vite)\b/i.test(command.trimStart());
}

/** Risk classification is conservative and independent of QA certification. */
function isCheckExecutionCommand(command: string): boolean {
  if (
    command
      .split(/\s+/)
      .some((token) =>
        /^(?:--help|--version|--listtests|--list-tests|--list|--showconfig)(?:=.*)?$|^-[hv]$/i.test(
          token,
        ),
      )
  ) {
    return false;
  }
  return /^(?:npx\s+)?(?:(?:vitest\s+run|biome\s+check|vite\s+build)(?:\s|$)|(?:jest|mocha|tsc|eslint)(?:\s|$))/i.test(
    command.trimStart(),
  );
}

type ShellLexemes = {
  tokens: string[];
  controlSyntax: boolean;
  malformed: boolean;
};

const CONTROL_OR_REDIRECTION_CHARS = new Set([
  ";",
  "&",
  "|",
  "<",
  ">",
  "(",
  ")",
  "$",
  "`",
  "\n",
  "\r",
]);

function isShellWhitespace(char: string): boolean {
  return /\s/.test(char);
}

/**
 * Conservative shell lexer used only for permission risk classification. It is
 * intentionally not a shell interpreter: quoted text is normalized enough to
 * expose concatenated/obfuscated executables, while real control, redirection,
 * or expansion syntax fails closed. Malformed input also fails closed.
 */
function lexShellCommand(command: string): ShellLexemes {
  const tokens: string[] = [];
  let current = "";
  let hasCurrent = false;
  let quote: "'" | '"' | undefined;
  let controlSyntax = false;
  let malformed = false;

  const pushToken = () => {
    if (!hasCurrent) return;
    tokens.push(current);
    current = "";
    hasCurrent = false;
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else current += char;
      continue;
    }
    if (char === "\\") {
      const next = command[index + 1];
      if (next === undefined) {
        malformed = true;
        break;
      }
      current += next;
      hasCurrent = true;
      index += 1;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === "$" || char === "`") controlSyntax = true;
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      hasCurrent = true;
      continue;
    }
    if (char === "\n" || char === "\r") {
      controlSyntax = true;
      pushToken();
      continue;
    }
    if (isShellWhitespace(char)) {
      pushToken();
      continue;
    }
    if (CONTROL_OR_REDIRECTION_CHARS.has(char)) {
      controlSyntax = true;
      continue;
    }
    current += char;
    hasCurrent = true;
  }
  if (quote) malformed = true;
  pushToken();
  return { tokens, controlSyntax, malformed };
}

function executableName(token: string): string {
  const base = token.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  return base.replace(/\.(?:exe|cmd|bat|ps1)$/i, "");
}

function hasArbitraryExecutablePath(token: string): boolean {
  if (!/[\\/]/.test(token)) return false;
  const normalized = token.replaceAll("\\", "/").toLowerCase();
  return !(
    normalized.startsWith("/bin/") ||
    normalized.startsWith("/usr/bin/") ||
    normalized.startsWith("c:/windows/system32/")
  );
}

const SIMPLE_READ_ONLY_EXECUTABLES = new Set([
  "basename",
  "cat",
  "cd",
  "df",
  "dirname",
  "du",
  "echo",
  "false",
  "file",
  "grep",
  "head",
  "ls",
  "printf",
  "ps",
  "pwd",
  "readlink",
  "realpath",
  "stat",
  "tail",
  "test",
  "true",
  "type",
  "uname",
  "wc",
  "which",
  "whoami",
]);

const GIT_READ_ONLY_SUBCOMMANDS = new Set(["blame", "log", "rev-parse", "show", "status"]);

function isSimpleReadOnlyCommand(tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const executableToken = tokens[0];
  if (!executableToken || /^[A-Za-z_][A-Za-z0-9_]*=/.test(executableToken)) return false;
  if (hasArbitraryExecutablePath(executableToken)) return false;
  const executable = executableName(executableToken);
  if (executable === "git") {
    const subcommand = tokens[1]?.toLowerCase();
    return subcommand !== undefined && GIT_READ_ONLY_SUBCOMMANDS.has(subcommand);
  }
  return SIMPLE_READ_ONLY_EXECUTABLES.has(executable);
}

/**
 * Risk verdict for a raw shell command string, shared by `bash` and
 * `terminal_run`. This is approval classification, not sandboxing or proof of
 * authorization: anything compound, malformed, expanded, unknown, or capable
 * of arbitrary execution fails closed; only a small read-only allowlist can
 * run without an approval prompt.
 */
export function classifyShellCommand(command: string): ToolClassification {
  if (isGitWriteCommand(command)) {
    return { action: "git.write", dangerous: true };
  }
  if (isDeviceWriteCommand(command)) {
    return { action: "file.delete", dangerous: true };
  }
  if (isFileDeleteCommand(command)) {
    return { action: "file.delete", dangerous: true };
  }
  const lexed = lexShellCommand(command);
  if (
    isCheckExecutionCommand(command) ||
    isUnresolvedPackageManagerCheckCommand(command) ||
    isExpandedCheckCommand(command)
  ) {
    return { action: "shell.execute", dangerous: true };
  }
  if (
    lexed.malformed ||
    lexed.controlSyntax ||
    isMutatingShellCommand(lexed.tokens.join(" ")) ||
    !isSimpleReadOnlyCommand(lexed.tokens)
  ) {
    return { action: "shell.execute", dangerous: true };
  }
  return { action: "shell.execute", dangerous: false };
}

/** Built-in bash shares terminal_run's raw-command risk policy. */
const bashClassifier: ToolClassifier = (event) => classifyShellCommand(getToolTarget(event));

export class ToolRegistry {
  private readonly entries = new Map<string, ToolCatalogEntry>();
  private readonly definitions = new Map<string, ToolDefinition>();
  private readonly classifiers = new Map<string, ToolClassifier>();
  private customToolsRevision = 0;

  /** Changes whenever custom registration changes, including same-name replacements. */
  get revision(): number {
    return this.customToolsRevision;
  }

  constructor(builtins: ToolCatalogEntry[] = BUILTIN_TOOL_CATALOG) {
    for (const entry of builtins) {
      this.entries.set(entry.name, entry);
    }
    this.classifiers.set("bash", bashClassifier);
  }

  /** Register a custom LLM-callable tool. It joins the activation/permission/UI pipeline. */
  registerTool(input: RegisterToolInput): void {
    const entry: ToolCatalogEntry = { ...input.entry, kind: "custom" };
    this.entries.set(entry.name, entry);
    this.definitions.set(entry.name, input.definition);
    if (input.classify) {
      this.classifiers.set(entry.name, input.classify);
    }
    this.customToolsRevision += 1;
  }

  /** Remove a previously registered custom tool (no-op for builtins/unknown). */
  unregisterTool(name: string): void {
    if (this.entries.get(name)?.kind !== "custom") {
      return;
    }
    this.entries.delete(name);
    this.definitions.delete(name);
    this.classifiers.delete(name);
    this.customToolsRevision += 1;
  }

  /** Active tool names for a profile → `createAgentSession({ tools })`. */
  resolveActiveTools(profile: ToolProfileName, overrides?: ToolOverrides): string[] {
    const active = new Set<string>();
    for (const entry of this.entries.values()) {
      if (entry.profiles.includes(profile)) {
        active.add(entry.name);
      }
    }
    for (const name of overrides?.enable ?? []) {
      active.add(name);
    }
    for (const name of overrides?.disable ?? []) {
      active.delete(name);
    }
    return [...active];
  }

  /** Custom tool definitions active for a profile → `createAgentSession({ customTools })`. */
  getCustomToolDefinitions(profile: ToolProfileName, overrides?: ToolOverrides): ToolDefinition[] {
    const active = new Set(this.resolveActiveTools(profile, overrides));
    const definitions: ToolDefinition[] = [];
    for (const [name, definition] of this.definitions) {
      if (active.has(name)) {
        definitions.push(definition);
      }
    }
    return definitions;
  }

  /** Decide whether a tool call needs approval and under which permission action. */
  classify(event: ToolCallEvent): ToolClassification {
    const classifier = this.classifiers.get(event.toolName);
    if (classifier) {
      return classifier(event);
    }
    const entry = this.entries.get(event.toolName);
    if (entry) {
      return {
        action: entry.permission.action ?? DEFAULT_ACTION,
        dangerous: entry.permission.danger !== "safe",
      };
    }
    if (event.toolName.startsWith("mcp_")) {
      return { action: "mcp.call", dangerous: true };
    }
    if (event.toolName.startsWith("mcp_")) {
      return { action: "mcp.call", dangerous: true };
    }
    // Keep destructive-name classification for diagnostics; all other unknown names also fail closed.
    if (/delete|remove/i.test(event.toolName)) {
      return { action: "file.delete", dangerous: true };
    }
    return { action: DEFAULT_ACTION, dangerous: true };
  }

  isKnownTool(name: string): boolean {
    return this.entries.has(name) || this.classifiers.has(name);
  }

  getEntry(name: string): ToolCatalogEntry | undefined {
    return this.entries.get(name);
  }

  capabilitiesFor(name: string): ToolCapability[] {
    const entry = this.entries.get(name);
    if (!entry) {
      return ["write"];
    }
    if (entry.capabilities) {
      return entry.capabilities;
    }
    if (entry.readOnly === false || entry.permission.danger !== "safe") {
      return ["write"];
    }
    return ["read"];
  }

  isReadOnlySafe(name: string): boolean {
    return !this.capabilitiesFor(name).some((capability) => WRITE_CAPABILITIES.has(capability));
  }

  matchesSelector(name: string, selector: string): boolean {
    const trimmed = selector.trim();
    if (!trimmed) {
      return false;
    }
    if (this.entries.has(trimmed)) {
      return name === trimmed;
    }
    const normalized = trimmed.toLowerCase();
    for (const entryName of this.entries.keys()) {
      if (entryName.toLowerCase() === normalized) {
        return name === entryName;
      }
    }
    return this.capabilitiesFor(name).includes(normalized as ToolCapability);
  }
}

/** Process-wide registry seeded with the built-in tools. */
export const toolRegistry = new ToolRegistry();
