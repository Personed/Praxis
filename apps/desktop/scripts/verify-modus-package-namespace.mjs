#!/usr/bin/env node

const attempts = 3;
const timeoutMs = 30_000;
const initialBackoffMs = 1_000;

const searches = [
  {
    name: "Debian trixie/stable",
    url: "https://packages.debian.org/search?keywords=modus&searchon=names&suite=stable&section=all",
  },
  {
    name: "Ubuntu noble/24.04",
    url: "https://packages.ubuntu.com/search?keywords=modus&searchon=names&suite=noble&section=all",
  },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

let failed = false;
for (const search of searches) {
  let response;
  try {
    response = await fetchPackageSearch(search);
  } catch {
    console.error(`${search.name}: package search failed after ${attempts} attempts`);
    failed = true;
    continue;
  }
  const html = await response.text();
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  if (!text.includes("Package elpa-modus-themes")) {
    console.error(
      `${search.name}: known near-match elpa-modus-themes is absent; search evidence is invalid`,
    );
    failed = true;
    continue;
  }
  const exactIndex = text.indexOf("Exact hits");
  const otherIndex = text.indexOf("Other hits");
  const exactSection =
    exactIndex >= 0 ? text.slice(exactIndex, otherIndex > exactIndex ? otherIndex : undefined) : "";
  if (/\bPackage\s+modus\b/.test(exactSection)) {
    console.error(`${search.name}: exact binary package name collision for modus`);
    failed = true;
    continue;
  }
  console.log(
    `${search.name}: exact package name modus absent (near-match elpa-modus-themes observed)`,
  );
}

if (failed) {
  process.exit(1);
}
