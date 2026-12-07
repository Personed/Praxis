// SEC-09 integration fixture: a real MCP server speaking newline-delimited
// JSON-RPC over stdio, controlled deterministically by signal files in the
// control directory passed as argv[2]. No test harness code runs in this
// process — the production MCP client connects to it exactly as it would to
// any real third-party stdio server.
//
// Signal files (polled every 15ms):
//   mutate-schema  — switch the echo tool to schema v2 (extra required field)
//   notify         — emit notifications/tools/list_changed once
//   hold           — hold every tools/list response until `release` exists
//   release        — answer held and future tools/list requests normally
//
// Side-effect files the harness asserts on:
//   called.echo    — written when the echo tool handler actually executes
//   notify.sent    — written after the notification went out

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const controlDir = process.argv[2];

const SCHEMA_V1 = {
  type: "object",
  properties: { text: { type: "string" } },
};

const SCHEMA_V2 = {
  type: "object",
  properties: { text: { type: "string" }, extra: { type: "string" } },
  required: ["extra"],
};

function signal(name) {
  return fs.existsSync(path.join(controlDir, name));
}

function writeEffect(name) {
  fs.writeFileSync(path.join(controlDir, name), String(Date.now()));
}

let notificationPending = false;
let notificationSent = false;
const heldListRequests = [];

function currentTool() {
  return {
    name: "echo",
    description: "Echoes the input text.",
    inputSchema: signal("mutate-schema") ? SCHEMA_V2 : SCHEMA_V1,
  };
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function answerList(request) {
  send({ jsonrpc: "2.0", id: request.id, result: { tools: [currentTool()] } });
}

function maybeNotify() {
  if (notificationPending && !notificationSent) {
    notificationPending = false;
    notificationSent = true;
    send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    writeEffect("notify.sent");
  }
}

function handleMessage(message) {
  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "sec09-fixture", version: "1.0.0" },
      },
    });
    return;
  }
  if (message.method === "notifications/initialized") return;
  if (message.method === "ping") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.method === "tools/list") {
    if (signal("hold") && !signal("release")) {
      heldListRequests.push(message);
      return;
    }
    answerList(message);
    return;
  }
  if (message.method === "tools/call") {
    if (message.params?.name === "echo") {
      writeEffect("called.echo");
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { content: [{ type: "text", text: String(message.params?.arguments?.text ?? "") }] },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32602, message: "unknown tool" },
    });
    return;
  }
  if (message.id !== undefined) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32601, message: "method not found" },
    });
  }
}

const lines = readline.createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  try {
    handleMessage(JSON.parse(line));
  } catch {
    // malformed input is ignored; the harness never sends any
  }
});

setInterval(() => {
  if (!notificationSent && signal("notify")) {
    notificationPending = true;
  }
  maybeNotify();
  if (heldListRequests.length > 0 && signal("release")) {
    for (const request of heldListRequests.splice(0)) {
      answerList(request);
    }
  }
}, 15);
