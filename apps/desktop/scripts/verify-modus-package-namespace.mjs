#!/usr/bin/env node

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

let failed = false;
for (const search of searches) {
  const response = await fetch(search.url);
  if (!response.ok) {
    console.error(`${search.name}: package search failed with HTTP ${response.status}`);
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
