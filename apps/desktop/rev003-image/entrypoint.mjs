import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const runtimeDir = process.env.XDG_RUNTIME_DIR ?? "/tmp/rev003-runtime";
await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
if (process.env.HOME) await mkdir(process.env.HOME, { recursive: true, mode: 0o700 });

const children = new Set();
let closing = false;
let exitCode = 0;

function close(code) {
  if (closing) return;
  closing = true;
  exitCode = code;
  for (const child of children) child.kill("SIGTERM");
  const timer = setTimeout(() => process.exit(exitCode), 3000);
  timer.unref();
  Promise.all(
    [...children].map(
      (child) =>
        new Promise((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) resolve();
          else child.once("close", resolve);
        }),
    ),
  ).then(() => process.exit(exitCode));
}

function start(program, args, { fatal = true } = {}) {
  const child = spawn(program, args, { stdio: "ignore" });
  children.add(child);
  child.once("error", () => fatal && close(1));
  child.once("exit", () => fatal && close(1));
  return child;
}

process.once("SIGTERM", () => close(0));
process.once("SIGINT", () => close(0));

start("dbus-daemon", [
  "--session",
  "--nofork",
  `--address=${process.env.DBUS_SESSION_BUS_ADDRESS}`,
]);
start("Xvfb", [
  process.env.DISPLAY,
  "-screen",
  "0",
  "1440x900x24",
  "-nolisten",
  "tcp",
  "-noreset",
  "-ac",
]);

const deadline = Date.now() + 10_000;
let displayReady = false;
while (!closing && !displayReady) {
  displayReady = await new Promise((resolve) => {
    const check = spawn("xdpyinfo", [], { stdio: "ignore" });
    check.once("error", () => resolve(false));
    check.once("exit", (code) => resolve(code === 0));
  });
  if (!displayReady) {
    if (Date.now() >= deadline) close(1);
    await delay(100);
  }
}

if (!closing) {
  start("openbox", []);
  const [program, ...args] = process.argv.slice(2);
  if (!program) {
    process.stdin.resume();
  } else {
    const command = spawn(program, args, { stdio: "inherit" });
    children.add(command);
    command.once("error", () => close(1));
    command.once("exit", (code, signal) => close(code ?? (signal ? 1 : 0)));
  }
}
