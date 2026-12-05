#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const attempts = 3;
const timeoutMs = 30_000;
const initialBackoffMs = 1_000;
const debianSearch = {
  name: "Debian trixie/stable",
  url: "https://packages.debian.org/search?keywords=modus&searchon=names&suite=stable&section=all",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function parseAptPackageNames(output) {
  return output
    .split("\n")
    .map((line) => line.trim().split(/\s+/, 1)[0])
    .filter(Boolean);
}

export function classifyModusAptSearch(output) {
  const names = parseAptPackageNames(output);
  const nearMatches = names.filter((name) => name !== "modus");
  return {
    exact: names.includes("modus"),
    nearMatches,
    preferredNearMatch: nearMatches.includes("elpa-modus-themes")
      ? "elpa-modus-themes"
      : (nearMatches[0] ?? null),
  };
}

function aptCacheSearch(pattern) {
  const result = spawnSync("apt-cache", ["search", "--names-only", pattern], {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`apt-cache search failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`apt-cache search ${pattern} exited ${result.status}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

export function validateUbuntuAptNamespace(search = aptCacheSearch, log = console.log) {
  const classification = classifyModusAptSearch(search("modus"));
  if (classification.exact) {
    throw new Error("Ubuntu apt namespace already contains an exact modus package");
  }
  if (classification.preferredNearMatch) {
    log(
      `Ubuntu apt namespace: exact package name modus absent (near-match ${classification.preferredNearMatch} observed)`,
    );
    return;
  }

  const aptControl = parseAptPackageNames(search("^apt$"));
  if (!aptControl.includes("apt")) {
    throw new Error("Ubuntu apt namespace evidence is empty and the apt vacuity control is absent");
  }
  const synthetic = classifyModusAptSearch("modus-synthetic - synthetic near-match control\n");
  if (synthetic.exact || synthetic.preferredNearMatch !== "modus-synthetic") {
    throw new Error("Ubuntu apt namespace synthetic near-match control failed");
  }
  log(
    "Ubuntu apt namespace: exact package name modus absent; no real modus near-match in index, apt vacuity control present, synthetic near-match classification verified",
  );
}

async function fetchPackageSearch(search) {
  let backoffMs = initialBackoffMs;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    console.log(`${search.name}: attempt ${attempt}/${attempts}`);
    try {
      const response = await fetch(search.url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`${search.name}: attempt ${attempt}/${attempts} failed: ${message}`);
      if (attempt === attempts) {
        throw error;
      }
      await sleep(backoffMs);
      backoffMs *= 2;
    }
  }
  throw new Error("unreachable retry state");
}

async function validateDebianNamespace() {
  let response;
  try {
    response = await fetchPackageSearch(debianSearch);
  } catch (error) {
    console.error(`${debianSearch.name}: package search failed after ${attempts} attempts`);
    throw error;
  }
  const html = await response.text();
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  if (!text.includes("Package elpa-modus-themes")) {
    throw new Error(
      `${debianSearch.name}: known near-match elpa-modus-themes is absent; search evidence is invalid`,
    );
  }
  const exactIndex = text.indexOf("Exact hits");
  const otherIndex = text.indexOf("Other hits");
  const exactSection =
    exactIndex >= 0 ? text.slice(exactIndex, otherIndex > exactIndex ? otherIndex : undefined) : "";
  if (/\bPackage\s+modus\b/.test(exactSection)) {
    throw new Error(`${debianSearch.name}: exact binary package name collision for modus`);
  }
  console.log(
    `${debianSearch.name}: exact package name modus absent (near-match elpa-modus-themes observed)`,
  );
}

export async function main() {
  validateUbuntuAptNamespace();
  await validateDebianNamespace();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  });
}
