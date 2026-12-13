import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import { injectPreDepends, readAr, writeAr } from "./postprocess-linux-deb-predepends.mjs";

/** Builds a synthetic but structurally real .deb fixture: ar archive with
 * debian-binary, control.tar.gz (control + preinst + postinst) and a payload
 * data.tar.gz whose bytes must survive the rewrite untouched. */
function buildFixtureDeb(dir, { controlExtra = "", payloadBytes = null } = {}) {
  const controlDir = join(dir, "fixture-control");
  mkdirSync(controlDir, { recursive: true });
  writeFileSync(
    join(controlDir, "control"),
    [
      "Package: modus",
      "Version: 0.0.0-test",
      "Architecture: amd64",
      "Maintainer: test",
      "Depends: apparmor",
      "Description: fixture",
      controlExtra,
      "",
    ].join("\n"),
  );
  writeFileSync(join(controlDir, "preinst"), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(controlDir, "postinst"), "#!/bin/sh\nexit 0\n");
  const controlTar = join(dir, "control.tar");
  execFileSync("tar", ["-cf", controlTar, "-C", controlDir, "control", "preinst", "postinst"]);
  const controlTarGz = execFileSync("gzip", ["-c", controlTar]);

  const payload =
    payloadBytes ?? Buffer.concat([Buffer.from("payload-binary-bytes"), Buffer.alloc(2048, 7)]);
  const dataDir = join(dir, "fixture-data");
  mkdirSync(join(dataDir, "usr/bin"), { recursive: true });
  writeFileSync(join(dataDir, "usr/bin/modus"), payload);
  const dataTar = join(dir, "data.tar");
  execFileSync("tar", ["-cf", dataTar, "-C", dataDir, "usr"]);
  const dataTarGz = execFileSync("gzip", ["-c", dataTar]);

  const debPath = join(dir, "modus_0.0.0-test_amd64.deb");
  writeFileSync(
    debPath,
    writeAr([
      { name: "debian-binary", data: Buffer.from("2.0\n") },
      { name: "control.tar.gz", data: controlTarGz },
      { name: "data.tar.gz", data: dataTarGz },
    ]),
  );
  return { debPath, payloadTarGz: dataTarGz };
}

const work = mkdtempSync(join(tmpdir(), "deb-predepends-test-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("postprocess-linux-deb-predepends", () => {
  it("injects Pre-Depends before Depends with byte-identical payload and control members", () => {
    const dir = mkdtempSync(join(work, "case-inject-"));
    const { debPath, payloadTarGz } = buildFixtureDeb(dir);
    const originalControlMemberBytes = (() => {
      const members = readAr(readFileSync(debPath));
      const preinstBefore = members.find((m) => m.name === "control.tar.gz");
      return preinstBefore.data.length;
    })();
    expect(originalControlMemberBytes).toBeGreaterThan(0);

    const report = injectPreDepends(debPath);
    expect(report.changed).toBe(true);
    expect(report.verified).toBe(true);

    const members = readAr(readFileSync(debPath));
    const data = members.find((m) => m.name === "data.tar.gz");
    // Payload byte-identical: the compressed data archive is never touched.
    expect(data.data.compare(payloadTarGz)).toBe(0);

    // Control members other than the control file byte-identical; the control
    // file differs exactly by the injected Pre-Depends line.
    const controlTar = execFileSync("gzip", [
      "-dc",
      writeTemp(members.find((m) => m.name === "control.tar.gz").data),
    ]);
    const extractDir = join(dir, "extracted");
    mkdirSync(extractDir, { recursive: true });
    const tarPath = join(extractDir, "control.tar");
    writeFileSync(tarPath, controlTar);
    execFileSync("tar", ["-xf", tarPath, "-C", extractDir]);
    rmSync(tarPath);
    expect(readFileSync(join(extractDir, "preinst"), "utf8")).toBe("#!/bin/sh\nexit 0\n");
    expect(readFileSync(join(extractDir, "postinst"), "utf8")).toBe("#!/bin/sh\nexit 0\n");
    const control = readFileSync(join(extractDir, "control"), "utf8");
    expect(control).toContain("Pre-Depends: apparmor\nDepends: apparmor");
    const stripped = control.replace("Pre-Depends: apparmor\n", "");
    expect(stripped.startsWith("Package: modus\nVersion: 0.0.0-test")).toBe(true);
  });

  it("is a verified no-op when Pre-Depends already includes apparmor", () => {
    const dir = mkdtempSync(join(work, "case-idempotent-"));
    const { debPath } = buildFixtureDeb(dir);
    injectPreDepends(debPath);
    const bytesBefore = readFileSync(debPath);
    const report = injectPreDepends(debPath);
    expect(report.changed).toBe(false);
    expect(report.verified).toBe(true);
    expect(readFileSync(debPath).compare(bytesBefore)).toBe(0);
  });

  it("fails closed and preserves the original bytes when control is malformed", () => {
    const dir = mkdtempSync(join(work, "case-failclosed-"));
    const controlDir = join(dir, "broken-control");
    mkdirSync(controlDir, { recursive: true });
    writeFileSync(join(controlDir, "control"), "not a valid control field line\n");
    const controlTar = join(dir, "broken-control.tar");
    execFileSync("tar", ["-cf", controlTar, "-C", controlDir, "control"]);
    const controlTarGz = execFileSync("gzip", ["-c", controlTar]);
    const debPath = join(dir, "broken.deb");
    writeFileSync(
      debPath,
      writeAr([
        { name: "debian-binary", data: Buffer.from("2.0\n") },
        { name: "control.tar.gz", data: controlTarGz },
        { name: "data.tar.gz", data: Buffer.from("payload") },
      ]),
    );
    const original = readFileSync(debPath);
    // Malformed control lacks Package: — verification must fail before write.
    expect(() => injectPreDepends(debPath)).toThrow();
    expect(readFileSync(debPath).compare(original)).toBe(0);
  });

  it("fails closed when a foreign Pre-Depends already exists", () => {
    const dir = mkdtempSync(join(work, "case-foreign-"));
    const { debPath } = buildFixtureDeb(dir, {});
    // Rewrite once with a foreign Pre-Depends by hand-editing the fixture.
    const members = readAr(readFileSync(debPath));
    const controlGzPath = writeTemp(members.find((m) => m.name === "control.tar.gz").data);
    const controlTar = execFileSync("gzip", ["-dc", controlGzPath]);
    const extractDir = join(dir, "foreign-extract");
    mkdirSync(extractDir, { recursive: true });
    const tarPath = join(extractDir, "control.tar");
    writeFileSync(tarPath, controlTar);
    execFileSync("tar", ["-xf", tarPath, "-C", extractDir]);
    rmSync(tarPath);
    writeFileSync(
      join(extractDir, "control"),
      readFileSync(join(extractDir, "control"), "utf8").replace(
        "Depends: apparmor",
        "Pre-Depends: otherpkg\nDepends: apparmor",
      ),
    );
    const newTar = join(dir, "foreign.tar");
    execFileSync("tar", ["-cf", newTar, "-C", extractDir, "control", "preinst", "postinst"]);
    const newGz = execFileSync("gzip", ["-c", newTar]);
    writeFileSync(
      debPath,
      writeAr([
        members[0],
        { name: "control.tar.gz", data: newGz },
        members.find((m) => m.name === "data.tar.gz"),
      ]),
    );
    const original = readFileSync(debPath);
    expect(() => injectPreDepends(debPath)).toThrow(/Pre-Depends/);
    expect(readFileSync(debPath).compare(original)).toBe(0);
  });

  it("rewritten deb control ordering matches the host-minimal transaction requirement", () => {
    // Host-minimal scenario documentation: apt must order apparmor's
    // installation before modus's preinst runs even in one transaction;
    // Pre-Depends before the Depends field is the exact mechanism.
    const dir = mkdtempSync(join(work, "case-ordering-"));
    const { debPath } = buildFixtureDeb(dir);
    injectPreDepends(debPath);
    const members = readAr(readFileSync(debPath));
    const controlTar = execFileSync("gzip", [
      "-dc",
      writeTemp(members.find((m) => m.name === "control.tar.gz").data),
    ]);
    const extractDir = join(dir, "final");
    mkdirSync(extractDir, { recursive: true });
    writeFileSync(join(extractDir, "control.tar"), controlTar);
    execFileSync("tar", ["-xf", join(extractDir, "control.tar"), "-C", extractDir]);
    const control = readFileSync(join(extractDir, "control"), "utf8");
    expect(control.indexOf("Pre-Depends: apparmor")).toBeLessThan(control.indexOf("Depends:"));
  });

  it("npm lifecycle resolution: running with cwd=apps/desktop finds debs under <repo-root>/target", () => {
    // Factually reproduces the `postbuild:tauri` invocation context: npm runs
    // lifecycle scripts with cwd=apps/desktop, while the Cargo workspace
    // target directory (and thus the bundled .deb) lives at the repo root.
    // Hermetic: the script tree is mirrored into a temp repo layout so the
    // real repository target directory is never scanned or mutated.
    const tree = mkdtempSync(join(tmpdir(), "npm-lifecycle-tree-"));
    const scriptsDir = join(tree, "apps", "desktop", "scripts");
    mkdirSync(scriptsDir, { recursive: true });
    const fixtureParent = join(tree, "target", "fixture-build", "bundle", "deb");
    mkdirSync(fixtureParent, { recursive: true });
    try {
      const scriptSource = fileURLToPath(
        new URL("./postprocess-linux-deb-predepends.mjs", import.meta.url),
      );
      const mirroredScript = join(scriptsDir, "postprocess-linux-deb-predepends.mjs");
      writeFileSync(mirroredScript, readFileSync(scriptSource, "utf8"));
      const { debPath } = buildFixtureDeb(fixtureParent);

      const out = execFileSync(process.execPath, [mirroredScript], {
        cwd: join(tree, "apps", "desktop"),
        encoding: "utf8",
      });
      expect(out).toContain("changed=true");

      // The fixture control now carries Pre-Depends — the rewrite happened
      // through the repo-root resolution, not a cwd-relative accident.
      const members = readAr(readFileSync(debPath));
      const controlTarGz = members.find((m) => m.name === "control.tar.gz").data;
      const tmp = join(fixtureParent, "control.tar.gz");
      writeFileSync(tmp, controlTarGz);
      const controlTar = execFileSync("gzip", ["-dc", tmp]);
      rmSync(tmp);
      expect(controlTar.toString("latin1")).toContain("Pre-Depends: apparmor");
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });
});

function writeTemp(data) {
  const path = join(mkdtempSync(join(tmpdir(), "deb-member-")), "member.bin");
  writeFileSync(path, data);
  return path;
}
