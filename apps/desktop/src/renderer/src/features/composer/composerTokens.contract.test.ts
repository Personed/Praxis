import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  IconBook2,
  IconCube,
  IconFileText,
  IconFolder,
  IconGitBranch,
  IconListSearch,
  IconMessage2,
  IconNotebook,
  IconPencil,
  IconReportSearch,
  IconSearch,
  IconTerminal2,
  IconWorld,
} from "@tabler/icons-react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { InspectGlyph, SkillTokenContent, tokenMeta } from "./composerTokens";

type Case = {
  kind: "meta" | "skill";
  input: Record<string, unknown>;
  expected: { icon: string; label: string; detail?: string };
};

function iconKind(icon: ReactNode): string {
  if (!isValidElement(icon)) {
    return "file";
  }
  if (icon.type === "img") {
    return "material-file";
  }
  if (icon.type === InspectGlyph) {
    return "inspect";
  }
  const tabler = new Map<unknown, string>([
    [IconFolder, "folder"],
    [IconBook2, "doc"],
    [IconTerminal2, "terminal"],
    [IconWorld, "browser"],
    [IconGitBranch, "git-branch"],
    [IconMessage2, "message"],
    [IconReportSearch, "report-search"],
    [IconListSearch, "list-search"],
    [IconNotebook, "notebook"],
    [IconSearch, "search"],
    [IconPencil, "pencil"],
    [IconFileText, "file"],
  ]);
  return tabler.get(icon.type) ?? "file";
}

describe("composer token Rust contract cases", () => {
  const fixture = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../../ui-contracts/agent/composer-tokens.cases.json"),
      "utf8",
    ),
  ) as { cases: Case[] };

  it.each(fixture.cases)("matches %#", (testCase) => {
    if (testCase.kind === "skill") {
      const name = testCase.input.name as string;
      const element = SkillTokenContent({ skill: { name, path: name } }) as ReactElement<{
        children: ReactNode[];
      }>;
      const children = element.props.children;
      const iconWrapper = children[0] as ReactElement<{ children: ReactNode }>;
      const labelWrapper = children[1] as ReactElement<{ children: ReactNode }>;
      const icon = iconWrapper.props.children as ReactElement;
      expect(iconWrapper.type).toBe("span");
      expect(icon.type).toBe(IconCube);
      expect(labelWrapper.props.children).toBe(testCase.expected.label);
      return;
    }
    const meta = tokenMeta(testCase.input as never);
    expect({
      icon: iconKind(meta.icon),
      label: meta.label,
      ...(meta.detail === undefined ? {} : { detail: meta.detail }),
    }).toEqual(testCase.expected);
  });
});
