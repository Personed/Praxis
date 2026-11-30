// Snapshots the installed pi-ai bundled model catalog and pi-coding-agent provider
// display names and built-in OAuth providers into JSON for the Rust model registry. Run after bumping pi packages:
//   node scripts/generate-pi-builtin-models.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getOAuthProviders } from "@earendil-works/pi-ai/oauth";
import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = resolve(root, "crates/modus-model-registry/data/pi-builtin-models.json");

export async function buildPiBuiltinModels() {
  const packageVersion = (name) =>
    JSON.parse(
      readFileSync(resolve(root, `node_modules/@earendil-works/${name}/package.json`), "utf8"),
    ).version;
  const { BUILT_IN_PROVIDER_DISPLAY_NAMES } = await import(
    pathToFileURL(
      resolve(
        root,
        "node_modules/@earendil-works/pi-coding-agent/dist/core/provider-display-names.js",
      ),
    ).href
  );
  return {
    piAiVersion: packageVersion("pi-ai"),
    piCodingAgentVersion: packageVersion("pi-coding-agent"),
    providers: Object.fromEntries(
      getBuiltinProviders().map((provider) => [provider, getBuiltinModels(provider)]),
    ),
    displayNames: BUILT_IN_PROVIDER_DISPLAY_NAMES,
    oauthProviders: getOAuthProviders().map(({ id, name, modifyModels }) => ({
      id,
      name,
      modifyModels: typeof modifyModels === "function",
    })),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(outputPath, `${JSON.stringify(await buildPiBuiltinModels(), null, 2)}\n`, "utf8");
  console.log(`Wrote ${outputPath}`);
}
