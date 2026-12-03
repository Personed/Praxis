#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import process from "node:process";

const forbidden = [
  "modus-icu-collator",
  "rust_icu",
  "icu_collator",
  "libicu",
  "icu4c",
  "icuin",
  "icuuc",
  "icudt",
];
const tree = execFileSync("cargo", ["tree", "-p", "app", "--edges", "normal"], {
  encoding: "utf8",
});
for (const needle of forbidden.slice(0, 3)) {
  if (tree.includes(needle)) {
    throw new Error(
      `production app dependency graph contains validation collator dependency: ${needle}`,
    );
  }
}
for (const file of [
  "apps/desktop/src-tauri/Cargo.toml",
  "apps/desktop/package.json",
  "package.json",
]) {
  const text = fs.readFileSync(file, "utf8");
  if (text.includes("modus-icu-collator") || text.includes("rust_icu")) {
    throw new Error(`production manifest references validation collator dependency: ${file}`);
  }
}

const artifact = process.argv[2];
if (artifact) {
  if (!fs.existsSync(artifact)) throw new Error(`artifact does not exist: ${artifact}`);
  let output = "";
  if (process.platform === "darwin") {
    output = execFileSync("otool", ["-L", artifact], { encoding: "utf8" });
  } else if (process.platform === "linux") {
    output = execFileSync("ldd", [artifact], { encoding: "utf8" });
  } else if (process.platform === "win32") {
    output = execFileSync("dumpbin", ["/DEPENDENTS", artifact], { encoding: "utf8", shell: true });
  }
  if (forbidden.some((needle) => output.toLowerCase().includes(needle.toLowerCase()))) {
    throw new Error(`production artifact links an ICU/collator dependency: ${artifact}`);
  }
  console.log(`artifact ICU scan clean: ${artifact}`);
}
console.log("production dependency graph is free of modus-icu-collator/rust_icu");
