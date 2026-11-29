import { generateManifest } from "material-icon-theme";
import type { FileEntry } from "../../../../shared/contracts";

const MATERIAL_ICON_PREFIX = "../../../../../../../node_modules/material-icon-theme/icons/";

const materialIconManifest = generateManifest();
const materialIconModules = import.meta.glob<string>(
  "../../../../../../../node_modules/material-icon-theme/icons/*.svg",
  {
    eager: true,
    import: "default",
    query: "?url",
  },
);

type MaterialIconManifest = typeof materialIconManifest;

/** Pure folder/file icon-id selection against a material-icon manifest. */
export function materialIconIdForEntry(
  entry: Pick<FileEntry, "kind" | "name" | "relativePath">,
  expanded: boolean,
  manifest: MaterialIconManifest = materialIconManifest,
): string | undefined {
  const name = entry.name.toLowerCase();
  if (entry.kind === "directory") {
    return expanded
      ? (manifest.folderNamesExpanded?.[name] ?? manifest.folderExpanded)
      : (manifest.folderNames?.[name] ?? manifest.folder);
  }
  return materialIconIdForFile(entry.relativePath, manifest);
}

/** Pure file icon-id selection: exact basename/path first, then longest extension suffix. */
export function materialIconIdForFile(
  relativePath: string,
  manifest: MaterialIconManifest = materialIconManifest,
): string | undefined {
  const normalized = relativePath.replace(/\\/g, "/").toLowerCase();
  const name = normalized.split("/").at(-1) ?? normalized;
  const byName = manifest.fileNames?.[name] ?? manifest.fileNames?.[normalized];
  if (byName) return byName;

  const parts = name.split(".");
  for (let index = 1; index < parts.length; index += 1) {
    const suffix = parts.slice(index).join(".");
    const byExtension = manifest.fileExtensions?.[suffix];
    if (byExtension) return byExtension;
  }
  return manifest.file;
}

/** Pure icon-definition projection to the SVG file name; module URL resolution stays host-bound. */
export function materialIconFileName(
  id: string,
  manifest: MaterialIconManifest = materialIconManifest,
): string | undefined {
  const iconPath = manifest.iconDefinitions?.[id]?.iconPath;
  return iconPath?.split("/").at(-1);
}

export function materialIconForEntry(entry: FileEntry, expanded: boolean): string | undefined {
  const id = materialIconIdForEntry(entry, expanded);
  return id ? materialIconUrl(id) : undefined;
}

export function materialIconForFile(path: string): string | undefined {
  const id = materialIconIdForFile(path);
  return id ? materialIconUrl(id) : undefined;
}

function materialIconUrl(id: string): string | undefined {
  const fileName = materialIconFileName(id);
  return fileName ? materialIconModules[`${MATERIAL_ICON_PREFIX}${fileName}`] : undefined;
}
