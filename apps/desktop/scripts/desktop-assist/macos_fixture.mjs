import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

// Use the real JXA interpreter, Foundation and both pipes. Only the app tree
// and confirmation are simulated. A CI runner must never request TCC grants.
const adapter = readFileSync(
  new URL("../../src/main/desktop-assist/macos.jxa", import.meta.url),
  "utf8",
);
const fixture = `
let label = "Salvar";
let count = 0;
const geometry = {
  position: () => [20, 40], size: () => [100, 30],
  attributes: {byName: key => ({value: () => key === "AXMinimized" ? false : "fixed-id"})}
};
function button() {
  return Object.assign({}, geometry, {
    enabled: () => true, role: () => "AXButton", name: () => label,
    actions: {byName: name => ({exists: () => name === "AXPress", perform: () => { count++; }})}
  });
}
const win = Object.assign({}, geometry, {
  name: () => "Aplicação", role: () => "AXWindow", uiElements: () => [button()]
});
const app = {name: () => "Editor", unixId: () => 101, visible: () => true, windows: () => [win]};
function mockApplication() {
  return {applicationProcesses: {whose: () => () => [app]}};
}
mockApplication.currentApplication = () => ({
  displayDialog: (question, options) => {
    if (options.defaultButton !== "Cancelar" || question.indexOf(label) === -1) throw Error("Wrong prompt");
    if (scenario === "replace") label = "Excluir";
    return {buttonReturned: scenario === "cancel" ? "Cancelar" : "Ativar"};
  }
});
`;

for (const [scenario, expected] of [
  ["activate", "activated"],
  ["cancel", "cancelled"],
  ["replace", "changed"],
]) {
  const script = `const scenario = ${JSON.stringify(scenario)};
    ${fixture}
    (function(Application) { ${adapter} })(mockApplication);
    if (count !== (scenario === "activate" ? 1 : 0)) throw Error("Wrong action count");`;
  const proc = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
    env: { PRAXIS_HOST_PID: "1", PRAXIS_LANG: "pt-BR" },
    stdio: ["pipe", "pipe", "inherit"],
    timeout: 15000,
  });
  const done = new Promise((resolve) => proc.once("close", resolve));
  const lines = [];
  for await (const line of createInterface({ input: proc.stdout })) {
    if (!line.trim()) continue;
    lines.push(JSON.parse(line));
    if (lines.length <= 2) proc.stdin.write("1\n");
  }
  assert.equal(await done, 0);
  assert.deepEqual(lines, [
    { items: ["Editor — Aplicação"] },
    { items: ["Salvar"] },
    { kind: expected },
  ]);
}
console.log("JXA adapter, confirmation and target replacement passed");
