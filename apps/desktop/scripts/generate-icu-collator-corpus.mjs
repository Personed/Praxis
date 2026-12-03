#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const outputDir = path.resolve(process.argv[2] ?? "target/icu-collator-corpus");
const pairsPerLocale = Number(process.argv[3] ?? 5000);
const canonicalCases = Number(process.argv[4] ?? 200);

if (!Number.isInteger(pairsPerLocale) || pairsPerLocale < 1000) {
  throw new Error(
    "pairs-per-locale must be an integer >= 1000; reducing the zero-diff corpus is not allowed",
  );
}
if (!Number.isInteger(canonicalCases) || canonicalCases < 50) {
  throw new Error("canonical case count must be an integer >= 50");
}
if (new Intl.Collator().resolvedOptions().locale !== "en-US") {
  throw new Error(
    `Node oracle locale mismatch: need default en-US, got ${new Intl.Collator().resolvedOptions().locale}`,
  );
}

if (!process.versions.node.startsWith("24.21.") || process.versions.icu !== "78.3") {
  throw new Error(
    `Node oracle mismatch: need Node 24.21.x/ICU 78.3, got Node ${process.versions.node}/ICU ${process.versions.icu}`,
  );
}

const locales = [
  "en-US",
  "tr-TR",
  "sv-SE",
  "zh-CN",
  "da-DK",
  "lt-LT",
  "pt-BR",
  "de-DE-u-co-phonebk",
  "es-ES-u-co-trad",
];
const seed = 0x4d435049;

function mulberry32(state) {
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
const random = mulberry32(seed);
const int = (max) => Math.floor(random() * max);
const pick = (items) => items[int(items.length)];

const ascii = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;:!?_-+/\\";
const latin = "aàáâãäåæçèéêëìíîïñòóôõöøùúûüýÿ";
const combining = ["e\u0301", "a\u030a", "o\u0308", "Å", "ñ"];
const punctuation = [".", ",", ";", ":", "!", "?", "-", "_", "+", "/", "\\", "'", '"'];
const controls = Array.from({ length: 32 }, (_, index) => String.fromCharCode(index)).concat([
  "\u007f",
]);
const digits = ["0", "1", "2", "9", "\u0661", "\u0662", "\uff11\uff12"];
const cjkBmp = ["中", "文", "字", "汉", "語", "語", "水", "火", "木", "金", "土"];
const highPlane = ["𠀀", "𠀁", "𠀋", "𠮷", "𡃁", "𢀖", "𫝀", "😀", "😃", "🧡"];
const turkish = ["i", "ı", "I", "İ", "ş", "Ş", "ğ", "Ğ"];
const nordic = ["a", "å", "ä", "æ", "o", "ö", "ø", "z"];
const lithuanian = ["ą", "č", "ę", "ė", "į", "š", "ų", "ū", "ž", "y"];
const normalizationPairs = [
  ["é", "e\u0301"],
  ["å", "a\u030a"],
  ["ö", "o\u0308"],
  ["ñ", "n\u0303"],
  ["\ufb01", "fi"],
  ["①", "1"],
];

function randomUnitString() {
  const pools = [
    ascii,
    latin,
    punctuation,
    controls,
    digits,
    cjkBmp,
    highPlane,
    turkish,
    nordic,
    lithuanian,
    combining,
  ];
  const length = int(13);
  let output = "";
  for (let index = 0; index < length; index += 1) {
    if (random() < 0.025) {
      output += String.fromCharCode(0xd800 + int(0x800));
    } else {
      const pool = pick(pools);
      output += Array.isArray(pool) ? pick(pool) : pool[int(pool.length)];
    }
  }
  return output;
}

function utf16Hex(value) {
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    output += value.charCodeAt(index).toString(16).padStart(4, "0");
  }
  return output;
}

function writeCorpus() {
  const file = path.join(outputDir, "collation-corpus.jsonl");
  const stream = fs.createWriteStream(file);
  let total = 0;
  const directed = [
    ["中", "𠀀"],
    ["中", "𠀁"],
    ["𠀀", "𠀁"],
    ["汉", "𠀋"],
    ["字", "𡃁"],
    ["水", "𢀖"],
    ["火", "𫝀"],
    ["é", "é"],
    ["å", "å"],
    ["ﬁ", "fi"],
    ["I", "ı"],
    ["i", "İ"],
    ["å", "ä"],
    ["ö", "ø"],
    ["y", "į"],
    ["a", "A"],
    ["10", "2"],
    ["\u0001", "a"],
  ];
  for (const locale of locales) {
    const collator = new Intl.Collator(locale);
    for (const [left, right] of directed) {
      const sign = Math.sign(collator.compare(left, right));
      stream.write(
        `${JSON.stringify({ locale, left: utf16Hex(left), right: utf16Hex(right), expected: sign })}\n`,
      );
      total += 1;
    }
    for (let index = 0; index < pairsPerLocale; index += 1) {
      let left = randomUnitString();
      let right = randomUnitString();
      if (index % 97 === 0) {
        [left, right] = pick(normalizationPairs);
      }
      if (index % 101 === 0) {
        right = left;
      }
      const sign = Math.sign(collator.compare(left, right));
      stream.write(
        `${JSON.stringify({ locale, left: utf16Hex(left), right: utf16Hex(right), expected: sign })}\n`,
      );
      total += 1;
    }
  }
  stream.end();
  return { file, total };
}

async function trustModule() {
  const esbuild = await import("esbuild");
  const entry = path.resolve("apps/desktop/src/main/mcp/mcp-trust-store.ts");
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    external: ["node:*"],
  });
  return import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
  );
}

function validKey(index) {
  const keys = [
    "a",
    "A",
    "é",
    "é",
    "å",
    "ä",
    "ö",
    "ø",
    "中",
    "𠀀",
    "𠀁",
    "ı",
    "İ",
    "10",
    "2",
    "01",
    "4294967294",
    "4294967295",
    "z",
    "Z",
    " line\n",
    "\u0001",
  ];
  const key = pick(keys);
  return index % 11 === 0 ? key : `${key}-${index % 17}`;
}

function makeConfig(index, platform) {
  const root = platform === "win32" ? "C:\\work\\sample" : "/work/sample";
  const env = {};
  const headers = {};
  for (let keyIndex = 0; keyIndex < 8; keyIndex += 1) {
    env[validKey(index + keyIndex)] = `value-${keyIndex}`;
    headers[validKey(index + keyIndex + 3)] = `header-${keyIndex}`;
  }
  if (index % 2 === 0) {
    return {
      name: `server-${index}`,
      source: `${root}/.modus/mcp.json`,
      enabled: index % 3 !== 0,
      readOnlyToolAllowlist: [`tool-${index}`, "a-tool"],
      transport: "stdio",
      command: "node",
      args: ["server.mjs", `--x=${index}`],
      env,
      cwd: index % 5 === 0 ? undefined : root,
    };
  }
  return {
    name: `server-${index}`,
    source: `${root}/.modus/mcp.json`,
    enabled: index % 3 !== 0,
    readOnlyToolAllowlist: [`tool-${index}`, "a-tool"],
    transport: "http",
    url: "http://localhost:8123/mcp",
    headers,
  };
}

async function writeCanonical() {
  const trust = await trustModule();
  const file = path.join(outputDir, "canonical-shadow-cases.json");
  const rows = [];
  for (let index = 0; index < canonicalCases; index += 1) {
    const platform = index % 2 === 0 ? "posix" : "win32";
    const cwd = platform === "win32" ? "C:\\work" : "/work";
    const workspaceRoot = platform === "win32" ? "C:\\work\\sample" : "/work/sample";
    const resolvePath = (input) => path[platform].resolve(input);
    const config = makeConfig(index, platform);
    const canonical = trust.canonicalConfig(config, workspaceRoot, resolvePath);
    rows.push({
      name: `canonical-${index}`,
      host: { platform, cwd, driveCwds: {}, locale: "en-US" },
      workspaceRoot,
      config,
      canonicalJson: JSON.stringify(canonical),
      fingerprint: trust.getMcpConfigFingerprint(config, workspaceRoot, resolvePath),
      trustKey: trust.trustKey(config, workspaceRoot, resolvePath),
    });
  }
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, rows }, null, 2)}\n`);
  return { file, total: rows.length };
}

fs.mkdirSync(outputDir, { recursive: true });
const corpus = writeCorpus();
const canonical = await writeCanonical();
fs.writeFileSync(
  path.join(outputDir, "manifest.json"),
  `${JSON.stringify(
    {
      seed,
      pairsPerLocale,
      canonicalCases,
      node: process.versions.node,
      icu: process.versions.icu,
      unicode: process.versions.unicode,
      cldr: process.versions.cldr,
      locales,
      corpusCases: corpus.total,
    },
    null,
    2,
  )}\n`,
);
console.log(`generated ${corpus.total} collation cases in ${corpus.file}`);
console.log(`generated ${canonical.total} canonical shadow cases in ${canonical.file}`);
