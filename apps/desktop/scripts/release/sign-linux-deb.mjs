// Tauri signs the .deb before the AppArmor Pre-Depends rewrite. Sign the final
// bytes and verify the detached signature with the key shipped to clients.
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

const config = JSON.parse(
  readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url)),
);
const version = config.version;
const [file, ...extra] = process.argv.slice(2);
const repair = extra.length === 1 && extra[0] === "--repair-stale";
if (!file || (extra.length && !repair) || basename(file) !== `Modus_${version}_amd64.deb`) {
  throw new Error("Expected the single amd64 Debian package for the desktop version");
}
const field = (name) => execFileSync("dpkg-deb", ["-f", file, name], { encoding: "utf8" }).trim();
if (field("Version") !== version || !field("Pre-Depends").split(/,\s*/).includes("apparmor")) {
  throw new Error("Expected the post-processed Debian package with AppArmor Pre-Depends");
}

const hash = createHash("blake2b512");
for await (const chunk of createReadStream(file)) hash.update(chunk);
// Tauri stores a base64-encoded minisign file. Check the Ed25519 signature
// over the BLAKE2b prehash and the separately signed version binding.
const unpack = (s) => Buffer.from(s, "base64").toString("utf8").trimEnd().split(/\r?\n/);
const pub = Buffer.from(unpack(config.plugins.updater.pubkey)[1], "base64");
const digest = hash.digest();
function matchesPackage() {
  const [, encoded, comment, globalSig] = unpack(readFileSync(`${file}.sig`, "utf8"));
  const block = Buffer.from(encoded, "base64");
  if (
    pub.length !== 42 ||
    block.length !== 74 ||
    block.toString("ascii", 0, 2) !== "ED" ||
    !block.subarray(2, 10).equals(pub.subarray(2, 10)) ||
    !comment.startsWith("trusted comment: ") ||
    !comment.endsWith(`\tversion:${version}`)
  ) {
    throw new Error("Unexpected Debian signature, signing key or version");
  }

  const key = createPublicKey({
    format: "jwk",
    key: { kty: "OKP", crv: "Ed25519", x: pub.subarray(10).toString("base64url") },
  });
  const signature = block.subarray(10);
  const message = Buffer.concat([
    signature,
    Buffer.from(comment.slice("trusted comment: ".length)),
  ]);
  if (!verify(null, message, key, Buffer.from(globalSig, "base64"))) {
    throw new Error("Untrusted Debian signature metadata");
  }
  return verify(null, digest, key, signature);
}
if (repair && matchesPackage()) {
  throw new Error("Refusing to replace a valid signature");
}

const cli = fileURLToPath(import.meta.resolve("@tauri-apps/cli/tauri.js"));
execFileSync(process.execPath, [cli, "signer", "sign", "--app-version", version, file], {
  stdio: ["ignore", "ignore", "inherit"],
});

if (!matchesPackage()) {
  throw new Error("Debian package signature verification failed");
}
console.log(`Verified ${basename(file)} with the configured updater key`);
